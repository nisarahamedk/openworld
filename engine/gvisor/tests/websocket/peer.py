"""A peer outside the world, on real time (a chat server, a code host).

  peer.py ping PORT EVERY   sends "ping" at once and then every EVERY s of host time and counts the "pong"s (a websocket server)
  peer.py slow PORT AFTER   greets with "hi", then answers each line with "ok" AFTER s of host time (a slow API)
"""
import socket, sys, threading, time

mode, port, secs = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
srv = socket.create_server(("127.0.0.1", port))


def ping(c):
    def reader():
        n = 0
        for line in c.makefile("rb"):
            if line.strip() == b"pong":
                n += 1
                print(f"peer: pong {n}", flush=True)
    threading.Thread(target=reader, daemon=True).start()
    try:
        while True:
            c.sendall(b"ping\n")
            time.sleep(secs)
    except OSError:
        pass


def slow(c):
    c.sendall(b"hi\n")
    try:
        for _ in c.makefile("rb"):
            time.sleep(secs)
            c.sendall(b"ok\n")
    except OSError:
        pass


while True:
    conn, _ = srv.accept()
    threading.Thread(target=ping if mode == "ping" else slow, args=(conn,), daemon=True).start()
