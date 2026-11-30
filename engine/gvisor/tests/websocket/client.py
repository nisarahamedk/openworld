"""Runs inside the world.

  client.py ping PORT          answers the peer's pings while the main thread sleeps a day; the day must pass quickly
  client.py now PORT           reads the greeting and asks straight away; the answer must beat a 30 s timeout
  client.py later PORT         reads the greeting, sleeps a minute of world time, then asks; same
"""
import socket, sys, threading, time

mode, port = sys.argv[1], int(sys.argv[2])
s = socket.create_connection(("127.0.0.1", port))

if mode == "ping":
    def answer():
        for line in s.makefile("rb"):
            if line.strip() == b"ping":
                s.sendall(b"pong\n")
    threading.Thread(target=answer, daemon=True).start()
    t0 = time.time()
    time.sleep(86400)
    print(f"client: slept {(time.time() - t0) / 3600:.1f} h of world time", flush=True)
    sys.exit(0)

f = s.makefile("rb")
assert f.readline().strip() == b"hi"
if mode == "later":
    time.sleep(60)
s.sendall(b"req\n")
s.settimeout(30)
t0 = time.time()
try:
    line = f.readline()
except TimeoutError:
    print(f"client: TIMED OUT after {time.time() - t0:.1f} s of world time", flush=True)
    sys.exit(1)
print(f"client: {line.strip().decode()} after {time.time() - t0:.1f} s of world time", flush=True)
