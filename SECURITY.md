# Security policy

## Report a vulnerability

Please do not open a public issue. Use GitHub's private report instead: [Report a vulnerability](https://github.com/LuuKhoaHoc/seamdeck/security/advisories/new).

Include the output of `seamdeck --version`, your operating system, the agent app or editor you used it from, the steps to reproduce, and what an attacker would gain. Leave real tokens and private repository content out.

## Supported versions

Only the latest release is supported. A fix ships as a new release.

## In scope

- Reading or writing files outside what the command or tool was asked to touch.
- Running a command the user did not ask for, for example one planted in a topic file, a test report or a tracker response.
- Changing a tracker from a host that has not turned on `work.write`.
- Exposing a tracker token.
- A web page or another local user reaching `seamdeck web` or `seamdeck serve`.

## Known limits, not vulnerabilities

- The record is a trace, not a lock. Anyone who can edit the repository can edit it.
- Receipts and test reports are not signed. They prove as much as whoever wrote them.
- `seamdeck verify` runs the command you give it, with your permissions.
