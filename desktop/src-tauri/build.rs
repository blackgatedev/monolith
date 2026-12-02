use std::path::{Path, PathBuf};

/// Embed `skills/monolith/**` (repo root) as `SKILL_FILES: &[(&str, &str)]`.
/// Falls back to a placeholder SKILL.md when the folder doesn't exist yet.
fn embed_skill() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let root = manifest.join("..").join("..").join("skills").join("monolith");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    fn walk(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let p = e.path();
            println!("cargo:rerun-if-changed={}", p.display());
            if p.is_dir() {
                walk(base, &p, out);
            } else if std::fs::read_to_string(&p).is_ok() {
                let rel = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
                out.push((rel, p));
            }
        }
    }
    walk(&root, &root, &mut files);
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let mut code = String::from("pub static SKILL_FILES: &[(&str, &str)] = &[\n");
    if files.is_empty() {
        code.push_str("    (\"SKILL.md\", \"---\\nname: monolith\\ndescription: Read and edit the user's Monolith workspace through the monolith MCP server.\\n---\\n\\n# Monolith\\n\\nUse the `monolith` / `monolith-local` MCP tools to search, read and edit pages, databases and tasks.\\n\"),\n");
        code.push_str("    (\"VERSION\", \"0.0.0-placeholder\\n\"),\n");
        code.push_str("];\npub const SKILL_PLACEHOLDER: bool = true;\n");
    } else {
        for (rel, p) in &files {
            code.push_str(&format!("    ({:?}, include_str!({:?})),\n", rel, p.to_string_lossy()));
        }
        code.push_str("];\npub const SKILL_PLACEHOLDER: bool = false;\n");
    }
    std::fs::write(out_dir.join("skill_files.rs"), code).unwrap();
}

fn main() {
    embed_skill();
    tauri_build::build()
}
