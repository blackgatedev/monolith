//! Windows x64: capture the UI thread's call stack from the watchdog thread while it is stalled.
//! Addresses are collected with the thread suspended (RtlVirtualUnwind only, no symbol/loader
//! locks), then symbolized after resuming (module!export+offset via dbghelp exports).

#[cfg(all(windows, target_arch = "x86_64"))]
mod imp {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU32, Ordering};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HMODULE};
    use windows_sys::Win32::System::Diagnostics::Debug::{
        GetThreadContext, RtlLookupFunctionEntry, RtlVirtualUnwind, SymFromAddr, SymInitialize, SymSetOptions, CONTEXT,
        SYMBOL_INFO, UNW_FLAG_NHANDLER,
    };
    use windows_sys::Win32::System::LibraryLoader::{
        GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentThreadId, OpenThread, ResumeThread, SuspendThread, THREAD_GET_CONTEXT, THREAD_QUERY_INFORMATION,
        THREAD_SUSPEND_RESUME,
    };

    static MAIN_TID: AtomicU32 = AtomicU32::new(0);
    const CONTEXT_FULL_AMD64: u32 = 0x0010_000B;

    pub fn register_main_thread() {
        MAIN_TID.store(unsafe { GetCurrentThreadId() }, Ordering::SeqCst);
    }

    fn walk(h: HANDLE) -> Vec<u64> {
        let mut out = Vec::new();
        unsafe {
            if SuspendThread(h) == u32::MAX {
                return out;
            }
            let mut ctx: CONTEXT = std::mem::zeroed();
            ctx.ContextFlags = CONTEXT_FULL_AMD64;
            if GetThreadContext(h, &mut ctx) != 0 {
                for _ in 0..48 {
                    let pc = ctx.Rip;
                    if pc == 0 {
                        break;
                    }
                    out.push(pc);
                    let mut base = 0u64;
                    let f = RtlLookupFunctionEntry(pc, &mut base, std::ptr::null_mut());
                    if f.is_null() {
                        // leaf function: return address is on top of the stack
                        if ctx.Rsp == 0 {
                            break;
                        }
                        ctx.Rip = *(ctx.Rsp as *const u64);
                        ctx.Rsp += 8;
                    } else {
                        let mut handler_data: *mut c_void = std::ptr::null_mut();
                        let mut frame = 0u64;
                        RtlVirtualUnwind(UNW_FLAG_NHANDLER, base, pc, f, &mut ctx, &mut handler_data, &mut frame, std::ptr::null_mut());
                    }
                }
            }
            ResumeThread(h);
        }
        out
    }

    fn module_of(addr: u64) -> (String, u64) {
        unsafe {
            let mut m: HMODULE = std::ptr::null_mut();
            if GetModuleHandleExW(
                GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                addr as *const u16,
                &mut m,
            ) == 0
            {
                return ("?".into(), 0);
            }
            let mut buf = [0u16; 260];
            let n = GetModuleFileNameW(m, buf.as_mut_ptr(), buf.len() as u32) as usize;
            let path = String::from_utf16_lossy(&buf[..n]);
            let name = path.rsplit(['\\', '/']).next().unwrap_or(&path).to_string();
            (name, addr - m as u64)
        }
    }

    fn symbol(addr: u64) -> Option<(String, u64)> {
        #[repr(C)]
        struct Sym {
            info: SYMBOL_INFO,
            name: [u8; 256],
        }
        unsafe {
            let mut s: Sym = std::mem::zeroed();
            s.info.SizeOfStruct = std::mem::size_of::<SYMBOL_INFO>() as u32;
            s.info.MaxNameLen = 255;
            let mut disp = 0u64;
            if SymFromAddr(GetCurrentProcess(), addr, &mut disp, &mut s.info) == 0 {
                return None;
            }
            let p = s.info.Name.as_ptr() as *const u8;
            let len = (s.info.NameLen as usize).min(255);
            let name = String::from_utf8_lossy(std::slice::from_raw_parts(p, len)).to_string();
            Some((name, disp))
        }
    }

    fn proc_name(pid: u32) -> String {
        use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return format!("pid {pid}");
            }
            let mut buf = [0u16; 512];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut n);
            CloseHandle(h);
            if ok == 0 {
                return format!("pid {pid}");
            }
            let path = String::from_utf16_lossy(&buf[..n as usize]);
            format!("{} (pid {pid})", path.rsplit(['\\', '/']).next().unwrap_or(&path))
        }
    }

    /// Wait Chain Traversal: what the UI thread is waiting on, across processes
    /// (e.g. "SendMessage → thread 123 in msedgewebview2.exe (pid 456) → …").
    pub fn main_thread_wait_chain() -> Option<String> {
        use windows_sys::Win32::System::Diagnostics::Debug::{
            CloseThreadWaitChainSession, GetThreadWaitChain, OpenThreadWaitChainSession, WAITCHAIN_NODE_INFO, WCT_OUT_OF_PROC_FLAG,
            WCT_OUT_OF_PROC_COM_FLAG, WCT_OUT_OF_PROC_CS_FLAG,
        };
        let tid = MAIN_TID.load(Ordering::SeqCst);
        if tid == 0 {
            return None;
        }
        unsafe {
            let sess = OpenThreadWaitChainSession(0, None);
            if sess.is_null() {
                return None;
            }
            let mut nodes: [WAITCHAIN_NODE_INFO; 16] = std::mem::zeroed();
            let mut count = nodes.len() as u32;
            let mut cycle = 0;
            let ok = GetThreadWaitChain(
                sess,
                0,
                WCT_OUT_OF_PROC_FLAG | WCT_OUT_OF_PROC_COM_FLAG | WCT_OUT_OF_PROC_CS_FLAG,
                tid,
                &mut count,
                nodes.as_mut_ptr(),
                &mut cycle,
            );
            CloseThreadWaitChainSession(sess);
            if ok == 0 {
                return None;
            }
            let mut parts = Vec::new();
            for n in nodes.iter().take(count as usize) {
                // WCT object types: 1 CS, 2 SendMessage, 3 Mutex, 4 ALPC, 5 COM, 6 ThreadWait, 7 ProcessWait, 8 Thread, 9 COM activation, 10 Unknown, 11 Socket, 12 SMB
                let ty = n.ObjectType as i32;
                if ty == 8 {
                    let t = n.Anonymous.ThreadObject;
                    parts.push(format!("thread {} in {} (wait {} ms)", t.ThreadId, proc_name(t.ProcessId), t.WaitTime));
                } else {
                    let name = match ty { 1 => "CriticalSection", 2 => "SendMessage", 3 => "Mutex", 4 => "ALPC", 5 => "COM", 6 => "ThreadWait", 7 => "ProcessWait", 9 => "COM-activation", 11 => "Socket", 12 => "SMB", _ => "Unknown" };
                    let obj = String::from_utf16_lossy(&n.Anonymous.LockObject.ObjectName).trim_end_matches(char::from(0)).to_string();
                    parts.push(if obj.is_empty() { name.to_string() } else { format!("{name}({obj})") });
                }
            }
            Some(format!("{}{}", parts.join(" -> "), if cycle != 0 { " [DEADLOCK CYCLE]" } else { "" }))
        }
    }

    pub fn main_thread_stack() -> Option<Vec<String>> {
        let tid = MAIN_TID.load(Ordering::SeqCst);
        if tid == 0 {
            return None;
        }
        unsafe {
            let h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION, 0, tid);
            if h.is_null() {
                return None;
            }
            let pcs = walk(h);
            CloseHandle(h);
            static INIT: std::sync::Once = std::sync::Once::new();
            INIT.call_once(|| {
                SymSetOptions(0x0000_0002 | 0x0000_0010); // UNDNAME | DEFERRED_LOADS
                SymInitialize(GetCurrentProcess(), std::ptr::null(), 1);
            });
            Some(
                pcs.into_iter()
                    .map(|pc| {
                        let (m, off) = module_of(pc);
                        match symbol(pc) {
                            Some((s, d)) => format!("{m}!{s}+0x{d:x}"),
                            None => format!("{m}+0x{off:x}"),
                        }
                    })
                    .collect(),
            )
        }
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub use imp::{main_thread_stack, main_thread_wait_chain, register_main_thread};

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn register_main_thread() {}
#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn main_thread_stack() -> Option<Vec<String>> {
    None
}
#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn main_thread_wait_chain() -> Option<String> {
    None
}

/// Trace mode: hook the UI thread's sent messages and record (a) which window classes get
/// WM_WINDOWPOSCHANGING per second and (b) any single message handler that takes > 100 ms.
#[cfg(windows)]
pub mod msghook {
    use parking_lot::Mutex;
    use std::collections::HashMap;
    use std::time::Instant;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetClassNameW, SetWindowsHookExW, CWPRETSTRUCT, CWPSTRUCT, WH_CALLWNDPROC, WH_CALLWNDPROCRET,
    };

    thread_local! {
        static STACK: std::cell::RefCell<Vec<(Instant, u32, HWND)>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    pub static COUNTS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
    pub static SLOW: Mutex<Vec<String>> = Mutex::new(Vec::new());

    fn class(h: HWND) -> String {
        let mut buf = [0u16; 128];
        let n = unsafe { GetClassNameW(h, buf.as_mut_ptr(), 128) } as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    unsafe extern "system" fn call(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if code >= 0 {
            let c = unsafe { &*(lp as *const CWPSTRUCT) };
            STACK.with(|s| s.borrow_mut().push((Instant::now(), c.message, c.hwnd)));
            if matches!(c.message, 0x0046 | 0x0005 | 0x0003) {
                let key = if c.message == 0x46 {
                    // WINDOWPOS: which window, its parent, the requested geometry and flags.
                    let wp = unsafe { &*(c.lParam as *const windows_sys::Win32::UI::WindowsAndMessaging::WINDOWPOS) };
                    let parent = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetParent(c.hwnd) };
                    format!(
                        "POS:{}@{:x}<{}> {},{} {}x{} f=0x{:x}",
                        class(c.hwnd), c.hwnd as usize, if parent.is_null() { "-".to_string() } else { class(parent) },
                        wp.x, wp.y, wp.cx, wp.cy, wp.flags
                    )
                } else {
                    format!("{}:{}", if c.message == 5 { "SIZE" } else { "MOVE" }, class(c.hwnd))
                };
                *COUNTS.lock().get_or_insert_with(HashMap::new).entry(key).or_default() += 1;
            }
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wp, lp) }
    }

    unsafe extern "system" fn ret(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if code >= 0 {
            let c = unsafe { &*(lp as *const CWPRETSTRUCT) };
            if let Some((t0, msg, hwnd)) = STACK.with(|s| s.borrow_mut().pop()) {
                let ms = t0.elapsed().as_millis();
                if ms > 100 && msg == c.message {
                    let mut v = SLOW.lock();
                    if v.len() < 200 {
                        v.push(format!("msg 0x{msg:04x} to {} took {ms} ms", class(hwnd)));
                    }
                }
            }
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wp, lp) }
    }

    /// Call on the UI thread.
    pub fn install() {
        unsafe {
            let tid = GetCurrentThreadId();
            SetWindowsHookExW(WH_CALLWNDPROC, Some(call), std::ptr::null_mut(), tid);
            SetWindowsHookExW(WH_CALLWNDPROCRET, Some(ret), std::ptr::null_mut(), tid);
        }
    }

    pub fn take_report() -> String {
        let counts = COUNTS.lock().take().unwrap_or_default();
        let slow = std::mem::take(&mut *SLOW.lock());
        let mut v: Vec<_> = counts.into_iter().collect();
        v.sort_by(|a, b| b.1.cmp(&a.1));
        let mut out = v.into_iter().take(10).map(|(k, n)| format!("{k}={n}")).collect::<Vec<_>>().join(" ");
        if !slow.is_empty() {
            out.push_str(&format!(" | slow: {}", slow.join("; ")));
        }
        out
    }
}
