# DeepSeek Harness (DSH) MCP Manager overlay

This local Cordis overlay adds one read-only Seamdeck server without replacing the manager's existing servers. It requires a profile that already mounts `@deepseek-ai/dsh-mcp-manager` **0.3.0-rc.1 or a compatible version exporting `./server`**. The 0.2.2-rc.5 package does not export this entry point. The row contract is pinned to [the upstream fixture](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/mcp/mcp-manager/tests/fixtures/server-rows.patch.yml).

## Generate a local overlay

After building the CLI and HTML:

```sh
bash build/package-deepseek.sh /absolute/new-output-dir /absolute/git-root /absolute/seamdeck /absolute/insight.html
```

The output is `cordis.patch.yml`. The generated launcher opts into the legacy read-only panel explicitly; it does not enable Compound or grant host writes. For a compatible disposable DSH profile, add it as an overlay with `--patch` using the CLI help for that version. It refers to the original binary, project, and HTML paths; keep them available on the host. Do not apply it over the live profile for a smoke test.

The native manager registration is tools-only. It does not add a native client slot or transfer project data to a renderer. Verify manager discovery and process teardown against the target version before relying on it.
