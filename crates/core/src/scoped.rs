//! The project path a host starts with must not pass through a symlink (Unix: Linux and macOS).
use rustix::{
    fs::{Mode, OFlags, openat},
    io::Errno,
};
use std::path::{Component, Path};

/// Open a project directory one path component at a time with `O_NOFOLLOW`; an error when the path
/// passes through a symlink or is not a directory.
pub fn check(root: &Path) -> Result<(), String> {
    let fail = |e: Errno| {
        let hint = if matches!(e, Errno::LOOP | Errno::NOTDIR) {
            " (the project path must not pass through a symlink; pass the real path, for example `pwd -P`)"
        } else {
            ""
        };
        format!("{}: {e}{hint}", root.display())
    };
    let dir = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut fd = if root.is_absolute() {
        openat(rustix::fs::CWD, "/", dir, Mode::empty()).map_err(fail)?
    } else {
        openat(rustix::fs::CWD, ".", dir, Mode::empty()).map_err(fail)?
    };
    for part in root.components() {
        let name = match part {
            Component::Normal(n) => n,
            Component::ParentDir => "..".as_ref(),
            _ => continue,
        };
        fd = openat(&fd, name, dir, Mode::empty()).map_err(fail)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_a_symlink_and_accepts_the_real_path() {
        let d = tempfile::tempdir().unwrap();
        // macOS keeps temp dirs behind a symlink.
        let root = d.path().canonicalize().unwrap();
        let (real, link) = (root.join("real"), root.join("link"));
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(check(&real).is_ok());
        assert!(check(&link).unwrap_err().contains("symlink"));
        assert!(check(&root.join("gone")).is_err());
    }
}
