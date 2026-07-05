# Handoff — Turn the spike server into a persistent LAN style-endpoint (RTX 4090 box)

**You are:** the AI agent on the RTX 4090 Linux workstation. **You already built and benchmarked the
model** (see `RESULTS.md`): `sd-turbo` + TensorRT, ~54 fps model-only, wire protocol on port 8765.
`server.py`, `run_server.sh`, the `.venv`, and cached TensorRT `engines/` are all present.

**What changed:** the client is moving off this box. A new **Electron browser on a Mac** (same LAN)
will now be the client. So the model needs to run as an **always-on endpoint reachable over the LAN**,
not a localhost spike. Your job is to productionize what you already have. **No model changes needed.**

Repo path assumed: `~/generative-ui/spike/local-gpu/` (adjust if you cloned elsewhere).

---

## Tasks

### 1. Expose on the LAN (currently localhost-only in practice)
- `server.py` already binds `0.0.0.0:8765` — confirm it does.
- Open the firewall for the LAN only (not the whole internet — good hygiene even for a fun project):
  ```bash
  sudo ufw allow from 192.168.0.0/16 to any port 8765 proto tcp   # adjust subnet to your LAN
  # (firewalld: sudo firewall-cmd --add-port=8765/tcp --permanent && sudo firewall-cmd --reload)
  ```
- Report the box's **LAN IP**: `hostname -I` (pick the LAN one, e.g. `192.168.1.x`).
- **Make the IP stable** so the Mac's `ws://<IP>:8765` doesn't break: set a DHCP reservation on the
  router (preferred) or a static IP. Tell me the final IP.

### 2. Run it as a persistent service (auto-start on boot, auto-restart on crash)
Create a systemd unit so the endpoint survives reboots and is always warm. `run_server.sh` already
sets the venv + HF cache + TensorRT `LD_LIBRARY_PATH`, so the unit just execs it:

```ini
# /etc/systemd/system/genui-style.service   (fill in <user> and the real path)
[Unit]
Description=Generative UI realtime style endpoint (sd-turbo + TensorRT)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=<user>
WorkingDirectory=/home/<user>/generative-ui/spike/local-gpu
ExecStart=/home/<user>/generative-ui/spike/local-gpu/run_server.sh
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```
```bash
sudo systemctl daemon-reload && sudo systemctl enable --now genui-style.service
systemctl status genui-style.service     # confirm it's running & listening
```
(If you'd rather not touch system-level systemd, a `tmux`/`nohup` + a restart-on-exit wrapper is an
acceptable fallback — just make sure it comes back after a crash. Note which you chose.)

### 3. ⚠️ Sort out GPU sharing with the vLLM stack
`RESULTS.md` says you brought **CableKnit's vLLM stack down** to free the GPU for the benchmark. That's
the real operational question here:
- vLLM defaults to `gpu_memory_utilization=0.9`, i.e. it grabs ~all VRAM. If it's up, this style
  endpoint will **OOM on load** (sd-turbo + TensorRT needs only ~2–4 GB, but it needs *some*).
- Check `nvidia-smi` for free VRAM with vLLM running. Decide and tell me which is true:
  - (a) They can **coexist** (lower vLLM's `gpu_memory_utilization` to leave headroom) — note that
    compute contention will still drop the style fps when both are busy.
  - (b) They **can't coexist**, so the style endpoint should only run when vLLM is down (document how
    to toggle — e.g. `systemctl stop vllm... && systemctl start genui-style`).
- For the **best browsing fps, the GPU wants to be mostly free** while I'm using the Electron browser.
  Just tell me the constraint so I know the tradeoff.

### 4. Survive client reconnects
The Electron client will connect / disconnect / reconnect across launches. Confirm the server:
- accepts a **new** connection cleanly after a previous client drops (one client at a time is fine —
  the `stream` pipeline isn't concurrency-safe, so don't worry about parallel clients),
- doesn't die when a client disconnects mid-frame (the handler should just end that coroutine and wait
  for the next connection).
Fix if needed. A quick test: connect with `bench_ws_client.py`, kill it, reconnect — server stays up.

### 5. (Optional but useful) Make resolution a launch flag
I want to test the **text-legibility vs fps** tradeoff from the Mac later. Resolution is baked into the
TensorRT engines, so it's a **restart-time** choice, not runtime:
- Add `--res 512|704` to `run_server.sh` / `server.py` (default 512). Each resolution builds its own
  engines once (~2.5 min) then caches under `engines/`. Confirm `--res 704` builds and runs, and note
  its model-only fps so I know the cost before we wire the browser to it. Leave the service on **512**
  by default.

---

## Report back

1. **The ws URL for the Mac:** `ws://<stable-LAN-IP>:8765`.
2. Confirmation it's **reachable from another machine** on the LAN (test from the Mac with
   `bench_client.html` → Server field = that URL → Start, or `websocat ws://<IP>:8765`).
3. Whether it **auto-starts on boot** (systemd enabled) and auto-restarts.
4. The **vLLM coexistence answer** (§3) — this is the one I most need.
5. If you did §5: the **704px model-only fps**.

That's it — you're not rebuilding anything, just making the working endpoint reliable and reachable.
Meanwhile I'm building the Electron browser on the Mac to point at that URL.
