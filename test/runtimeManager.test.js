const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { RuntimeManager, buildRuntimeCommand } = require("../src/runtimeManager");

class FakeStream extends EventEmitter {
  constructor() {
    super();
    this.stderr = new EventEmitter();
    this.writes = [];
  }

  write(value) {
    this.writes.push(value);
  }

  signal(value) {
    this.signalValue = value;
    this.emit("close", null, value);
  }

  destroy() {
    this.emit("close", null, "TERM");
  }
}

test("runtime commands install missing runtimes and preserve quoted custom commands", () => {
  const command = buildRuntimeCommand("node", "node -e 'console.log(\"hello\")'", "/srv/my app", "npm ci");
  assert.match(command, /Installing Node\.js/);
  assert.match(command, /__VYSSH_NEEDS_INPUT__/);
  assert.ok(command.includes("cd -- '/srv/my app'"));
  assert.ok(command.indexOf("cd -- '/srv/my app'") < command.indexOf("sh -c 'npm ci'"));
  assert.ok(command.indexOf("sh -c 'npm ci'") < command.indexOf("exec sh -c 'node -e"));
  assert.ok(!command.includes("sh -lc"));
  assert.match(command, /node -e '.*hello/);
  assert.ok(buildRuntimeCommand("node", "node index.js", "/srv/app").includes("npm install"));
  const pythonCommand = buildRuntimeCommand("python", "python3 main.py", "/srv/python");
  assert.ok(pythonCommand.includes("python3 -m venv .venv"));
  assert.ok(pythonCommand.includes('export PATH="$PWD/.venv/bin:$PATH"'));
  assert.ok(pythonCommand.indexOf("python3 -m venv .venv") < pythonCommand.indexOf('export PATH="$PWD/.venv/bin:$PATH"'));
  assert.ok(buildRuntimeCommand("python", "python3 main.py", "~/my app").includes('cd -- "$HOME"/\'my app\''));

  const dockerCommand = buildRuntimeCommand("docker", "docker compose up", "~/project");
  assert.match(dockerCommand, /Installing Docker/);
  assert.match(dockerCommand, /apt-get install -y --no-install-recommends docker\.io/);
  assert.match(dockerCommand, /Starting Docker service/);
  assert.ok(dockerCommand.includes("docker compose pull"));
  assert.ok(dockerCommand.includes('cd -- "$HOME"/\'project\''));
  assert.match(dockerCommand, /exec sh -c 'docker compose up'/);
  assert.ok(buildRuntimeCommand("node", "node index.js", ".", "").includes("Install command is empty, skipping"));
});

test("runtime manager only accepts prompted input and prefixes output", async () => {
  const manager = new RuntimeManager();
  const stream = new FakeStream();
  const client = {
    exec(command, options, callback) {
      assert.match(command, /python3 main\.py/);
      assert.ok(command.indexOf("cd -- '/srv/project'") < command.indexOf("sh -c 'python3 -m pip install -r requirements.txt'"));
      assert.ok(command.indexOf("sh -c 'python3 -m pip install -r requirements.txt'") < command.indexOf("exec sh -c 'python3 main.py'"));
      assert.deepEqual(options, { pty: false });
      callback(null, stream);
    }
  };
  const sshManager = { ensureConnected: () => client };

  const state = await manager.start("host-1", sshManager, "python", "python3 main.py", {
    cwd: "/srv/project",
    installCommand: "python3 -m pip install -r requirements.txt"
  });
  assert.equal(state.running, true);
  assert.equal(state.cwd, "/srv/project");
  assert.equal(state.installCommand, "python3 -m pip install -r requirements.txt");
  assert.throws(() => manager.sendInput("host-1", "no"), /No runtime input is currently requested/);

  stream.stderr.emit("data", Buffer.from("__VYSSH_NEEDS_INPUT__"));
  assert.equal(manager.snapshot("host-1").inputRequired, true);
  assert.equal(manager.snapshot("host-1").inputType, "password");
  assert.ok(manager.snapshot("host-1").logs.includes("[vyssh] sudo password: "));
  manager.sendInput("host-1", "secret");
  assert.deepEqual(stream.writes, ["secret\n"]);
  assert.equal(manager.snapshot("host-1").inputRequired, false);
  assert.equal(manager.snapshot("host-1").inputType, "text");

  stream.emit("data", Buffer.from("server ready\n"));
  assert.ok(manager.snapshot("host-1").logs.includes("[vyssh] server ready"));
  stream.emit("close", 0, null);
  assert.equal(manager.snapshot("host-1").running, false);
});

test("runtime manager stops an active process with TERM", async () => {
  const manager = new RuntimeManager();
  const stream = new FakeStream();
  const sshManager = {
    ensureConnected: () => ({
      exec(_command, _options, callback) {
        callback(null, stream);
      }
    })
  };

  await manager.start("host-1", sshManager, "node", "node index.js", { installCommand: "" });
  await manager.stop("host-1");

  assert.equal(stream.signalValue, "TERM");
  assert.equal(manager.snapshot("host-1").running, false);
  assert.ok(manager.snapshot("host-1").logs.includes("[vyssh] Process exited (TERM)"));
});

test("runtime manager rejects unknown runtime types and multiline commands", async () => {
  const manager = new RuntimeManager();
  const sshManager = { ensureConnected() { throw new Error("should not connect"); } };
  await assert.rejects(manager.start("host-1", sshManager, "bash", "echo hi"), /supported runtime/);
  await assert.rejects(manager.start("host-1", sshManager, "node", "echo hi\necho bye"), /single line/);
  await assert.rejects(manager.start("host-1", sshManager, "node", "echo hi", { cwd: "/tmp\n" }), /Working directory/);
  await assert.rejects(manager.start("host-1", sshManager, "node", "echo hi", { installCommand: "npm install\necho unsafe" }), /Install command/);
});

test("runtime manager accepts input for interactive run commands without a matched prompt", async () => {
  const manager = new RuntimeManager();
  const stream = new FakeStream();
  const sshManager = {
    ensureConnected: () => ({
      exec(_command, _options, callback) {
        callback(null, stream);
      }
    })
  };

  await manager.start("host-interactive", sshManager, "node", "node index.js", {
    installCommand: "",
    interactiveInput: true
  });
  assert.equal(manager.snapshot("host-interactive").interactiveInput, true);
  manager.sendInput("host-interactive", "hello");
  assert.deepEqual(stream.writes, ["hello\n"]);
  assert.equal(manager.snapshot("host-interactive").inputRequired, false);

  await manager.start("host-default", sshManager, "node", "node index.js", { installCommand: "" });
  assert.equal(manager.snapshot("host-default").interactiveInput, false);
  assert.throws(() => manager.sendInput("host-default", "hello"), /No runtime input is currently requested/);
});

test("runtime manager detects prompts written in Indonesian and y/n style", async () => {
  const manager = new RuntimeManager();
  const state = manager.stateFor("host-2");
  const writes = [];
  state.running = true;
  state.stream = { write: (value) => writes.push(value) };

  manager.appendText(state, "Masukkan nama: ");
  assert.equal(manager.snapshot("host-2").inputRequired, true);
  assert.equal(manager.snapshot("host-2").inputType, "text");
  manager.sendInput("host-2", "farel");
  assert.deepEqual(writes, ["farel\n"]);

  manager.appendText(state, "Lanjutkan? [y/N] ");
  assert.equal(manager.snapshot("host-2").inputRequired, true);
  manager.sendInput("host-2", "y");
  assert.deepEqual(writes, ["farel\n", "y\n"]);
});