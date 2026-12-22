# Local models on Rocky Linux 9

AGY Control can connect directly to `llm.asm` instead of routing local turns through the provider CLI. It discovers regular `.asmbin` files under `/opt/localqwen`, labels them under **Local** in the model picker, and stores local conversation history in the AGY Control database. The refresh button rescans that directory. Model filenames (without the extension) are model IDs; only install CPU models compatible with your `asm-llm` binary. Discovery does not verify weights or their architecture.

## Enable on the server

Prerequisites: the AGY Control checkout is `/opt/agy-control`, Node.js is `/usr/bin/node`, and the web service runs as `agyweb`. Install a trusted `/opt/localqwen/asm-llm` binary and at least one `.asmbin` file there, readable by the inference service and not writable by untrusted accounts. If you use a different install location or a different account, adapt `ExecStart` and the socket owner before installation. The service can override the model directory and executable with `LOCALQWEN_MODEL_DIR` and `LOCALQWEN_BINARY` in a systemd drop-in.

From the updated checkout after building AGY Control, run as root:

```bash
cd /opt/agy-control
install -m 0644 deploy/localqwen.slice deploy/localqwen-inference.service \
  deploy/localqwen-inference.socket /etc/systemd/system/
systemctl daemon-reload
systemctl set-property localqwen.slice CPUQuota=200% MemoryMax=3G MemorySwapMax=0
systemctl enable --now localqwen-inference.socket
```

Set `LOCAL_INFERENCE_SOCKET=/run/localqwen-inference.sock` in `/opt/agy-control/.env` and restart your AGY Control service. The socket is accessible only to the configured web-service account (and root), is not a TCP endpoint, and does not require `sudo` from AGY Control. The inference service uses a dynamic non-root UID with no host-network access. Every local request uses two threads, up to two vCPUs in aggregate, 3 GiB RAM and no swap. Only one generation can run at a time; a simultaneous request gets a busy response instead of queuing indefinitely.

After your first local turn, verify the service and quota:

```bash
systemctl status localqwen-inference.socket localqwen-inference.service
cg=$(systemctl show -p ControlGroup --value localqwen.slice)
cat "/sys/fs/cgroup${cg}/cpu.max" \
    "/sys/fs/cgroup${cg}/memory.max" \
    "/sys/fs/cgroup${cg}/memory.swap.max"
```

Expected values on a default cgroup v2 system: `200000 100000`, `3221225472`, and `0`. If the controllers are missing or unlimited, stop the socket and service until the limits can be enforced. Local chat is text-only and uses a bounded amount of recent conversation context. Errors are reported without a fallback to cloud models. Selecting a cloud model from a local conversation starts a separate conversation; local messages are not carried into the cloud.

## Commit & Push in chat

Select **Commit and push** from the chat skill menu, or submit `/commit-push` (or `@commit-push`). This immediately runs `git add .` in the authenticated conversation project, uses a local model to write a subject from a bounded sample of the staged diff, commits the captured tree, and pushes to the current branch's configured upstream without a preview. The model cannot choose the project, destination, or commands. Keep local-only files ignored; the skill blocks some common credential filenames but is not a secret scanner. Configure an upstream and non-interactive Git credentials. The skill does not bypass hooks, signing, or active clean filters. If push fails, the commit stays local; if commit fails after staging, changes may remain staged.

This command can be run from an existing Gemini or Codex conversation without sending the instruction or the Git summary to the cloud model. Ordinary cloud turns still follow their own provider settings. Keep model files and runtime binaries outside the AGY Control repository. Use only weights and runtimes whose licenses fit your intended use.
