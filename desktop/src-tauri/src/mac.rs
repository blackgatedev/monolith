//! Native macOS pieces of Monolith: the counterpart of the `win` modules in notify.rs, power.rs,
//! files.rs and discord/. AppKit and WebKit are reached through objc2, the bindings Tauri itself uses.
//!
//! Most calls are plain `msg_send!` on untyped objects. That keeps this file independent of the
//! per-class cargo features of the objc2 framework crates, and debug builds still check every
//! selector's argument and return types against the Objective-C runtime.

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, ProtocolObject};
use objc2::{class, define_class, msg_send, sel, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSPrintHeaderAndFooter, NSPrintJobSavingURL, NSPrintSaveJob, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification};
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{WKScriptMessage, WKScriptMessageHandler, WKUserContentController};
use std::cell::RefCell;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Set once the Tauri event loop is up. Helpers that hop to the main thread check it first, so
/// unit tests (no run loop) never wait on a main queue that nobody drains.
static APP_RUNNING: AtomicBool = AtomicBool::new(false);

pub fn mark_app_running() {
    APP_RUNNING.store(true, Ordering::SeqCst);
}

fn nsstr(s: &str) -> Retained<NSString> {
    NSString::from_str(s)
}

// ── Power and session events ───────────────────────────────────────────────

/// Sleep, wake, screen lock and unlock, as 'suspend' | 'resume' | 'lock' | 'unlock'. Call on the main
/// thread; the observers live for the rest of the process.
pub fn observe_power(sink: impl Fn(&'static str) + 'static) {
    let sink = Arc::new(sink);
    unsafe {
        let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        let workspace_center: *mut AnyObject = msg_send![workspace, notificationCenter];
        // Lock and unlock are only announced on the distributed centre.
        let distributed: *mut AnyObject = msg_send![class!(NSDistributedNotificationCenter), defaultCenter];
        let (locked, unlocked) = (nsstr("com.apple.screenIsLocked"), nsstr("com.apple.screenIsUnlocked"));
        let watched: [(*mut AnyObject, &NSString, &'static str); 4] = [
            (workspace_center, NSWorkspaceWillSleepNotification, "suspend"),
            (workspace_center, NSWorkspaceDidWakeNotification, "resume"),
            (distributed, &locked, "lock"),
            (distributed, &unlocked, "unlock"),
        ];
        for (center, name, event) in watched {
            if center.is_null() {
                continue;
            }
            let sink = sink.clone();
            let block = block2::RcBlock::new(move |_note: *mut AnyObject| (*sink)(event));
            let token: Option<Retained<AnyObject>> = msg_send![
                center,
                addObserverForName: name,
                object: std::ptr::null::<AnyObject>(),
                queue: std::ptr::null::<AnyObject>(),
                usingBlock: &*block
            ];
            // Dropping the token would not unregister it, but keep it anyway: it owns the block.
            std::mem::forget(token);
        }
    }
}

// ── Attention state (Focus, fullscreen, presenting) ────────────────────────

/// What the notification popups need to know about the rest of the system.
#[derive(Debug, Clone, Copy, Default)]
pub struct Attention {
    /// Some(true) while a Focus (Do Not Disturb) is on, Some(false) when it is known to be off.
    pub focus: Option<bool>,
    /// The frontmost app is in a fullscreen space or has hidden the menu bar and Dock (games).
    pub fullscreen: bool,
    /// The display is being mirrored (presenting).
    pub presenting: bool,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayIsInMirrorSet(display: u32) -> u32;
}

// NSApplicationPresentationOptions
const PRESENTATION_HIDE_DOCK: usize = 1 << 1;
const PRESENTATION_HIDE_MENU_BAR: usize = 1 << 3;
const PRESENTATION_FULL_SCREEN: usize = 1 << 10;

/// Safe from any thread. The fullscreen check runs on the main thread (AppKit), and only once the app
/// is up.
pub fn attention() -> Attention {
    let mut a = Attention { focus: focus_on(), ..Default::default() };
    a.presenting = unsafe { CGDisplayIsInMirrorSet(CGMainDisplayID()) != 0 };
    if APP_RUNNING.load(Ordering::SeqCst) {
        // "The presentation options currently in effect for the system", i.e. those of the active app.
        let options = dispatch2::run_on_main(|mtm| {
            let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            let options: usize = unsafe { msg_send![&*app, currentSystemPresentationOptions] };
            options
        });
        let hidden_chrome = options & PRESENTATION_HIDE_DOCK != 0 && options & PRESENTATION_HIDE_MENU_BAR != 0;
        a.fullscreen = options & PRESENTATION_FULL_SCREEN != 0 || hidden_chrome;
    }
    a
}

/// macOS has no public API that tells an ordinary app whether a Focus is on, so this reads the two
/// places that reflect it and treats anything unreadable as "don't know":
/// 1. `~/Library/DoNotDisturb/DB/Assertions.json` lists the active Focus assertions (newer systems
///    only let apps with Full Disk Access read it);
/// 2. Control Center shows its Focus item in the menu bar while a Focus is on, and records that in
///    its preferences. If the user pinned the item ("Always Show"), this says nothing.
fn focus_on() -> Option<bool> {
    if let Some(home) = std::env::var_os("HOME") {
        let path = std::path::Path::new(&home).join("Library/DoNotDisturb/DB/Assertions.json");
        if let Ok(text) = std::fs::read_to_string(path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let active = v.get("data").and_then(|d| d.as_array()).is_some_and(|stores| {
                    stores.iter().any(|s| s.get("storeAssertionRecords").and_then(|r| r.as_array()).is_some_and(|r| !r.is_empty()))
                });
                return Some(active);
            }
        }
    }
    let domain = nsstr("com.apple.controlcenter");
    let defaults = objc2_foundation::NSUserDefaults::initWithSuiteName(objc2_foundation::NSUserDefaults::alloc(), Some(&domain))?;
    let visible = defaults.objectForKey(&nsstr("NSStatusItem Visible FocusModes"))?;
    let visible: bool = unsafe { msg_send![&*visible, boolValue] };
    // The item's menu bar setting (per host): 2 or unset = "Show When Active", 18 = "Always Show",
    // 8 = "Don't Show". Only "when active" makes its visibility say anything about Focus.
    match unsafe { cf_host_integer(&nsstr("FocusModes"), &domain) } {
        Some(18) | Some(8) => None,
        _ => Some(visible),
    }
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFPreferencesCurrentUser: *const c_void;
    static kCFPreferencesCurrentHost: *const c_void;
    fn CFPreferencesCopyValue(key: *const c_void, application: *const c_void, user: *const c_void, host: *const c_void) -> *mut AnyObject;
}

/// An integer from the "current user, this host" preferences of `app` (the ByHost plist).
unsafe fn cf_host_integer(key: &NSString, app: &NSString) -> Option<isize> {
    // NSString is toll-free bridged to CFString.
    let value = CFPreferencesCopyValue(key as *const NSString as *const c_void, app as *const NSString as *const c_void, kCFPreferencesCurrentUser, kCFPreferencesCurrentHost);
    let value = Retained::from_raw(value)?;
    let is_number: bool = msg_send![&*value, isKindOfClass: class!(NSNumber)];
    if !is_number {
        return None;
    }
    Some(msg_send![&*value, integerValue])
}

// ── Notification popup windows ─────────────────────────────────────────────

// NSWindowCollectionBehavior
const BEHAVIOR_ALL_SPACES: usize = 1 << 0;
const BEHAVIOR_STATIONARY: usize = 1 << 4;
const BEHAVIOR_IGNORES_CYCLE: usize = 1 << 6;
const BEHAVIOR_FULLSCREEN_AUXILIARY: usize = 1 << 8;
/// NSStatusWindowLevel: above ordinary and floating windows, below the menu bar's menus.
const STATUS_WINDOW_LEVEL: isize = 25;

/// Make a card window behave like a system notification: on every Space, above other apps'
/// windows, out of Mission Control and the window cycle, and still there when Monolith is in the
/// background. Main thread only. (Focus is handled by `focusable(false)` on the builder.)
///
/// # Safety
/// `ns_window` must be a live NSWindow.
pub unsafe fn style_popup(ns_window: *mut c_void) {
    let window = ns_window as *mut AnyObject;
    if window.is_null() {
        return;
    }
    let behavior: usize = msg_send![window, collectionBehavior];
    let wanted = behavior | BEHAVIOR_ALL_SPACES | BEHAVIOR_STATIONARY | BEHAVIOR_IGNORES_CYCLE | BEHAVIOR_FULLSCREEN_AUXILIARY;
    let _: () = msg_send![window, setCollectionBehavior: wanted];
    let _: () = msg_send![window, setHidesOnDeactivate: false];
    let _: () = msg_send![window, setLevel: STATUS_WINDOW_LEVEL];
    let _: () = msg_send![window, setHasShadow: true];
}

// ── Save a webview as PDF (the counterpart of WebView2's PrintToPdf) ───────

/// Page setup in inches.
#[derive(Debug, Clone, Copy)]
pub struct PdfPage {
    pub width: f64,
    pub height: f64,
    pub margin_x: f64,
    pub margin_y: f64,
}

struct PrintDoneIvars {
    done: RefCell<Option<Box<dyn FnOnce(bool)>>>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the object is only used on the main thread.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MonolithPrintDone"]
    #[ivars = PrintDoneIvars]
    struct PrintDone;

    impl PrintDone {
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn did_run(&self, _operation: *mut AnyObject, success: bool, _context: *mut c_void) {
            let done = self.ivars().done.borrow_mut().take();
            if let Some(done) = done {
                done(success);
            }
        }
    }
);

impl PrintDone {
    fn new(mtm: MainThreadMarker, done: Box<dyn FnOnce(bool)>) -> Retained<Self> {
        let this = mtm.alloc::<PrintDone>().set_ivars(PrintDoneIvars { done: RefCell::new(Some(done)) });
        unsafe { msg_send![super(this), init] }
    }
}

thread_local! {
    /// Print delegates stay alive until their operation reports back (AppKit does not retain them).
    static PRINT_DELEGATES: RefCell<Vec<Retained<PrintDone>>> = const { RefCell::new(Vec::new()) };
}

/// Print `webview` (its `@media print` rendering, backgrounds included) straight into a PDF at `path`:
/// no print panel, no progress panel. `done` is called on the main thread with the outcome.
///
/// # Safety
/// `webview` must be a live WKWebView that is in a window. Main thread only.
pub unsafe fn print_pdf(webview: *mut c_void, path: &str, page: PdfPage, done: Box<dyn FnOnce(Result<(), String>)>) {
    let webview = webview as *mut AnyObject;
    let Some(mtm) = MainThreadMarker::new() else { return done(Err("PDF export must start on the main thread".into())) };
    let window: *mut AnyObject = if webview.is_null() { std::ptr::null_mut() } else { msg_send![webview, window] };
    if window.is_null() {
        return done(Err("the page is not in a window".into()));
    }
    let can_print: bool = msg_send![webview, respondsToSelector: sel!(printOperationWithPrintInfo:)];
    if !can_print {
        return done(Err("PDF export needs macOS 11 or later".into()));
    }

    // A private copy of the print settings: paper, margins, "save to this file".
    let shared: *mut AnyObject = msg_send![class!(NSPrintInfo), sharedPrintInfo];
    let info: Retained<AnyObject> = msg_send![shared, copy];
    const POINTS: f64 = 72.0;
    let paper = NSSize::new(page.width * POINTS, page.height * POINTS);
    let _: () = msg_send![&*info, setPaperSize: paper];
    let _: () = msg_send![&*info, setTopMargin: page.margin_y * POINTS];
    let _: () = msg_send![&*info, setBottomMargin: page.margin_y * POINTS];
    let _: () = msg_send![&*info, setLeftMargin: page.margin_x * POINTS];
    let _: () = msg_send![&*info, setRightMargin: page.margin_x * POINTS];
    let _: () = msg_send![&*info, setHorizontallyCentered: false];
    let _: () = msg_send![&*info, setVerticallyCentered: false];
    let _: () = msg_send![&*info, setJobDisposition: NSPrintSaveJob];
    let settings: *mut AnyObject = msg_send![&*info, dictionary];
    let url: Retained<AnyObject> = msg_send![class!(NSURL), fileURLWithPath: &*nsstr(path)];
    let _: () = msg_send![settings, setObject: &*url, forKey: NSPrintJobSavingURL];
    let no: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithBool: false];
    let _: () = msg_send![settings, setObject: &*no, forKey: NSPrintHeaderAndFooter];

    // Backgrounds are a preference of the webview (macOS 13.3+).
    let configuration: *mut AnyObject = msg_send![webview, configuration];
    let preferences: *mut AnyObject = msg_send![configuration, preferences];
    let has_backgrounds: bool = msg_send![preferences, respondsToSelector: sel!(setShouldPrintBackgrounds:)];
    if has_backgrounds {
        let _: () = msg_send![preferences, setShouldPrintBackgrounds: true];
    }

    let operation: *mut AnyObject = msg_send![webview, printOperationWithPrintInfo: &*info];
    if operation.is_null() {
        return done(Err("could not create the print operation".into()));
    }
    let _: () = msg_send![operation, setShowsPrintPanel: false];
    let _: () = msg_send![operation, setShowsProgressPanel: false];
    // WebKit's print view starts with an empty frame and then renders blank pages.
    let view: *mut AnyObject = msg_send![operation, view];
    if !view.is_null() {
        let _: () = msg_send![view, setFrame: NSRect::new(NSPoint::new(0.0, 0.0), paper)];
    }

    let delegate = PrintDone::new(
        mtm,
        Box::new(move |ok| done(if ok { Ok(()) } else { Err("PDF printing failed".into()) })),
    );
    PRINT_DELEGATES.with(|d| {
        let mut d = d.borrow_mut();
        d.retain(|p| p.ivars().done.borrow().is_some());
        d.push(delegate.clone());
    });
    let _: () = msg_send![
        operation,
        runOperationModalForWindow: window,
        delegate: &*delegate,
        didRunSelector: sel!(printOperationDidRun:success:contextInfo:),
        contextInfo: std::ptr::null_mut::<c_void>()
    ];
}

// ── Messages from a page to Rust (used by the Discord backend) ─────────────

struct ScriptSinkIvars {
    on_message: Box<dyn Fn(String)>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; WebKit calls the handler on the main thread.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MonolithScriptSink"]
    #[ivars = ScriptSinkIvars]
    struct ScriptSink;

    unsafe impl NSObjectProtocol for ScriptSink {}

    unsafe impl WKScriptMessageHandler for ScriptSink {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn did_receive(&self, _controller: &WKUserContentController, message: &WKScriptMessage) {
            // Only strings are accepted: the page posts JSON text.
            let body = unsafe { message.body() };
            if let Ok(text) = body.downcast::<NSString>() {
                (self.ivars().on_message)(text.to_string());
            }
        }
    }
);

/// Register `window.webkit.messageHandlers.<name>.postMessage(string)` on a webview's content
/// controller. The handler object is owned by the controller and goes away with the webview.
///
/// # Safety
/// `controller` must be the live WKUserContentController of a webview. Main thread only.
pub unsafe fn add_script_sink(controller: *mut c_void, name: &str, on_message: Box<dyn Fn(String)>) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    if controller.is_null() {
        return Err("no content controller".into());
    }
    let controller: &WKUserContentController = &*(controller as *const WKUserContentController);
    let sink = mtm.alloc::<ScriptSink>().set_ivars(ScriptSinkIvars { on_message });
    let sink: Retained<ScriptSink> = msg_send![super(sink), init];
    let name = nsstr(name);
    // Replace a handler left from an earlier webview with the same controller.
    controller.removeScriptMessageHandlerForName(&name);
    controller.addScriptMessageHandler_name(ProtocolObject::from_ref(&*sink), &name);
    Ok(())
}

// ── Small things ───────────────────────────────────────────────────────────

/// The name the user gave this Mac ("Ada’s MacBook Pro"), as System Settings shows it.
pub fn computer_name() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok()?;
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !name.is_empty()).then_some(name)
}

/// Folders where command-line tools usually live but that a Finder-launched app does not have on
/// its PATH (GUI apps get `/usr/bin:/bin:/usr/sbin:/sbin`).
pub fn extra_path_dirs(home: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut dirs: Vec<std::path::PathBuf> = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"].iter().map(std::path::PathBuf::from).collect();
    for rel in [".local/bin", ".npm-global/bin", ".bun/bin", ".cargo/bin", ".volta/bin", ".deno/bin", "bin"] {
        dirs.push(home.join(rel));
    }
    dirs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attention_is_safe_without_a_run_loop() {
        // No app is running in unit tests: this must return at once instead of waiting on the main queue.
        let a = attention();
        assert!(!a.fullscreen);
    }

    #[test]
    fn path_dirs_cover_homebrew() {
        let dirs = extra_path_dirs(std::path::Path::new("/Users/ada"));
        assert!(dirs.contains(&std::path::PathBuf::from("/opt/homebrew/bin")));
        assert!(dirs.contains(&std::path::PathBuf::from("/Users/ada/.local/bin")));
    }
}
