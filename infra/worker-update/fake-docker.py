#!/usr/bin/env python3
# A fake `docker` for infra/worker-update/test.sh: the containers and images live in $FAKE_DOCKER (a JSON file); every call is appended to $LOG.
# Only what worker-update.sh uses is implemented. FAKE_BAD=<digest>: a container on that image never logs «pipe-worker ready».
import json, os, sys

STATE = os.environ["FAKE_DOCKER"]
REPO = "ghcr.io/o/pipe-worker"
argv = sys.argv[1:]
with open(os.environ["LOG"], "a") as log:
    log.write("docker " + " ".join(argv) + "\n")
db = json.load(open(STATE))
cs, imgs = db["containers"], db["images"]


def save():
    json.dump(db, open(STATE, "w"), indent=1)


def full(name):
    c = cs[name]
    return {
        "Name": "/" + name, "Image": c["image_id"], "State": {"Running": c["running"]},
        "Config": {"Image": c["image"], "Env": c.get("env", []), "Labels": c.get("labels", {}), "StopTimeout": c.get("stop_timeout"),
                   "Entrypoint": imgs[c["image_id"]].get("entrypoint"), "Cmd": imgs[c["image_id"]].get("cmd"), "User": ""},
        "HostConfig": dict({"RestartPolicy": {"Name": c.get("restart", "no"), "MaximumRetryCount": 0}, "NetworkMode": "default"}, **c.get("host", {})),
        "Mounts": c.get("mounts", []),
        "NetworkSettings": {"Networks": {n: {} for n in c.get("networks", ["bridge"])}},
    }


def fmt(name, f):
    c = cs[name]
    return (f.replace("{{.Config.Image}}", c["image"]).replace("{{.State.Running}}", "true" if c["running"] else "false")
            .replace("{{.Image}}", c["image_id"])
            .replace('{{index .Config.Labels "com.docker.swarm.service.name"}}', c.get("labels", {}).get("com.docker.swarm.service.name", "<no value>")))


def digest_of(name):
    return imgs[cs[name]["image_id"]]["digests"][0].split("@")[1]


cmd = argv[0]
if cmd == "ps":
    if "--format" in argv:
        print("\n".join(cs))
    else:
        want = [a for a in argv if a.startswith("name=")][0][len("name=^"):-1]
        if want in cs: print("cid-" + want)
elif cmd == "inspect":
    if argv[1] == "-f":
        name = argv[3]
        if name not in cs: sys.exit(1)
        print(fmt(name, argv[2]))
    else:
        if argv[1] not in cs: sys.exit(1)
        print(json.dumps([full(argv[1])]))
elif cmd == "image" and argv[1] == "rm":
    iid = argv[-1]
    if any(c["image_id"] == iid for c in cs.values()): sys.stderr.write("image is being used\n"); sys.exit(1)
    imgs.pop(iid, None); save()
elif cmd == "image":
    if argv[2] == "-f":
        print("\n".join(imgs[argv[4]]["digests"]))
    else:
        i = imgs[argv[2]]
        print(json.dumps([{"Config": {"Env": i["env"], "Entrypoint": i.get("entrypoint"), "Cmd": i.get("cmd"), "User": ""}}]))
elif cmd == "top":
    # like the real one: the ps options must include a PID column
    fields = argv[argv.index("-eo") + 1].split(",") if "-eo" in argv else ["pid"]
    if os.environ.get("FAKE_TOP_FAIL") or "pid" not in fields:
        sys.stderr.write("Error response from daemon: Couldn't find PID field in ps output\n"); sys.exit(1)
    print("PID                 COMMAND")
    for n, line in enumerate(cs[argv[1]].get("top", ["node dist/index.js"])): print("%-19d %s" % (900 + n, line))
elif cmd == "pull":
    ref = argv[-1]
    if os.environ.get("FAKE_PULL_FAIL"): sys.stderr.write("pull access denied\n"); sys.exit(1)
    d = ref.split("@")[1]
    imgs["img-" + d] = {"digests": [ref], "env": ["PATH=/usr/bin", "NODE_VERSION=24"], "cmd": ["node", "dist/index.js"]}
    save()
elif cmd == "rename":
    cs[argv[2]] = cs.pop(argv[1]); save()
elif cmd == "stop":
    cs[argv[-1]]["running"] = False; save()
elif cmd == "start":
    cs[argv[-1]]["running"] = True; save()
elif cmd == "update":
    cs[argv[-1]]["restart"] = argv[argv.index("--restart") + 1]; save()
elif cmd == "rm":
    name = argv[-1]
    if name not in cs: sys.exit(1)
    del cs[name]; save()
elif cmd == "logs":
    name = argv[-1]
    if os.environ.get("FAKE_BAD") and digest_of(name) == os.environ["FAKE_BAD"]: print("Error: cannot find module")
    else: print('{"msg":"pipe-worker ready"}')
elif cmd == "run":
    args, image = argv[1:-1], argv[-1]
    with open(os.environ["LOG"] + ".run", "w") as f: f.write("\n".join(args) + "\n")
    name = args[args.index("--name") + 1]
    d = image.split("@")[1]
    env = [args[i + 1] for i, a in enumerate(args) if a == "-e"]
    mounts = [{"Type": "volume", "Name": args[i + 1].split(":")[0], "Destination": args[i + 1].split(":")[1], "RW": True} for i, a in enumerate(args) if a == "-v"]
    cs[name] = {"image": image, "image_id": "img-" + d, "running": True, "env": imgs["img-" + d]["env"] + env, "mounts": mounts,
                "restart": args[args.index("--restart") + 1] if "--restart" in args else "no"}
    save()
else:
    sys.stderr.write("fake docker: %s not implemented\n" % cmd); sys.exit(1)
