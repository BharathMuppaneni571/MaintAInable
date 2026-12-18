//! Install or remove the optional git pre-commit check.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Marks a hook as ours, so `uninstall` never removes someone else's.
pub const MARKER: &str = "# Installed by MaintAInable";

/// The hook script. It runs the analyzer it was installed with, falls back
/// to one on PATH, and never blocks a commit when neither is found.
pub fn script(binary: &Path, strict: bool) -> String {
    let flag = if strict { " --strict" } else { "" };
    let bin = binary.display().to_string().replace('\\', "/").replace('"', "\\\"");
    format!(
        r#"#!/bin/sh
{MARKER}: stops a commit that adds code needing a refactor.
# Skip it once with:  git commit --no-verify   (or MAINTAINABLE_SKIP=1 git commit)
# Remove it with:     maintainable hook uninstall
[ "$MAINTAINABLE_SKIP" = "1" ] && exit 0
bin="{bin}"
[ -x "$bin" ] || bin="$(command -v maintainable)"
if [ -z "$bin" ]; then
  echo "MaintAInable: analyzer not found, skipping the pre-commit check." >&2
  exit 0
fi
MAINTAINABLE_HOOK=1 exec "$bin" check{flag} --progress none "$(git rev-parse --show-toplevel)"
"#
    )
}

pub fn hook_path(repo: &Path) -> anyhow::Result<PathBuf> {
    let out = Command::new("git").args(["rev-parse", "--git-path", "hooks/pre-commit"]).current_dir(repo).output()?;
    anyhow::ensure!(out.status.success(), "{} is not inside a git repository", repo.display());
    let rel = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
    Ok(if rel.is_absolute() { rel } else { repo.join(rel) })
}

pub fn install(repo: &Path, binary: &Path, strict: bool) -> anyhow::Result<PathBuf> {
    let path = hook_path(repo)?;
    if let Ok(existing) = std::fs::read_to_string(&path) {
        anyhow::ensure!(
            existing.contains(MARKER),
            "{} already has a pre-commit hook. Add this line to it to run the check too:\n  \"{}\" check --progress none .",
            repo.display(),
            binary.display()
        );
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, script(binary, strict))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(path)
}

/// Removes the hook if it is ours. Returns whether there was one to remove.
pub fn uninstall(repo: &Path) -> anyhow::Result<bool> {
    let path = hook_path(repo)?;
    match std::fs::read_to_string(&path) {
        Ok(existing) if existing.contains(MARKER) => {
            std::fs::remove_file(&path)?;
            Ok(true)
        }
        Ok(_) => anyhow::bail!("the pre-commit hook in {} isn't MaintAInable's, so it was left alone", repo.display()),
        Err(_) => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        assert!(Command::new("git").args(["init", "-q"]).current_dir(dir.path()).status().unwrap().success());
        dir
    }

    #[test]
    fn installs_and_removes_only_its_own_hook() {
        let r = repo();
        let path = install(r.path(), Path::new("/opt/m/maintainable"), false).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(MARKER) && text.contains("check --progress none"));
        // Installing again just rewrites it.
        install(r.path(), Path::new("/opt/m/maintainable"), true).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("check --strict"));
        assert!(uninstall(r.path()).unwrap());
        assert!(!path.exists());
        assert!(!uninstall(r.path()).unwrap());

        // Someone else's hook is never replaced or removed.
        std::fs::write(&path, "#!/bin/sh\necho mine\n").unwrap();
        assert!(install(r.path(), Path::new("/x"), false).is_err());
        assert!(uninstall(r.path()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "#!/bin/sh\necho mine\n");
    }
}
