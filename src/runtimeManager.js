const RUNTIMES = Object.freeze({
  node: {
    label: "Node.js",
    check: "command -v node",
    defaultCommand: "node index.js",
    defaultInstallCommand: "if [ -f package.json ]; then npm install; else echo '[vyssh] No package.json, skipping dependency install'; fi",
    packages: { apt: "nodejs npm", dnf: "nodejs npm", yum: "nodejs npm", apk: "nodejs npm", pacman: "nodejs npm", brew: "node" }
  },
  python: {
    label: "Python",
    check: "command -v python3",
    defaultCommand: "python3 main.py",
    defaultInstallCommand: "if [ -f requirements.txt ]; then python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt; else echo '[vyssh] No requirements.txt, skipping dependency install'; fi",
    packages: { apt: "python3 python3-venv", dnf: "python3 python3-pip", yum: "python3 python3-pip", apk: "python3 py3-pip", pacman: "python python-pip", brew: "python" }
  },
  php: {
    label: "PHP",
    check: "command -v php",
    defaultCommand: "php -S 0.0.0.0:8000",
    defaultInstallCommand: "if [ -f composer.json ]; then composer install; else echo '[vyssh] No composer.json, skipping dependency install'; fi",
    packages: { apt: "php-cli composer", dnf: "php-cli composer", yum: "php-cli composer", apk: "php composer", pacman: "php composer", brew: "php composer" }
  },
  go: {
    label: "Go",
    check: "command -v go",
    defaultCommand: "go run .",
    defaultInstallCommand: "if [ -f go.mod ]; then go mod download; else echo '[vyssh] No go.mod, skipping dependency install'; fi",
    packages: { apt: "golang-go", dnf: "golang", yum: "golang", apk: "go", pacman: "go", brew: "go" }
  },
  docker: {
    label: "Docker",
    check: "command -v docker",
    defaultCommand: "docker compose up",
    defaultInstallCommand: "if [ -f compose.yaml ] || [ -f compose.yml ] || [ -f docker-compose.yaml ] || [ -f docker-compose.yml ]; then docker compose pull; else echo '[vyssh] No Compose file, skipping image pull'; fi",
    packages: { apt: "docker.io", dnf: "docker", yum: "docker", apk: "docker", pacman: "docker", brew: "docker" }
  }
});

const MAX_LOG_LINES = 600;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function quoteWorkingDirectory(value) {
  const rawDirectory = String(value || ".");
  if (/[\0\r\n]/.test(rawDirectory)) {
    throw new Error("Working directory must be a single line of 512 characters or fewer");
  }
  const directory = rawDirectory.trim();
  if (!directory || directory.length > 512) {
    throw new Error("Working directory must be a single line of 512 characters or fewer");
  }
  if (directory === "~") return 'cd -- "$HOME"';
  if (directory.startsWith("~/")) return `cd -- "$HOME"/${shellQuote(directory.slice(2))}`;
  return `cd -- ${shellQuote(directory)}`;
}

function buildRuntimeCommand(runtime, command, cwd = ".", installCommand) {
  const spec = RUNTIMES[runtime];
  if (!spec) throw new Error("Unsupported runtime type");
  const changeDirectory = quoteWorkingDirectory(cwd);
  const installText = installCommand === undefined
    ? spec.defaultInstallCommand
    : String(installCommand).trim();
  if (/[\0\r\n]/.test(installText) || installText.length > 1000) {
    throw new Error("Install command must be a single line of 1,000 characters or fewer");
  }
  const packages = spec.packages;
  const install = [
    `if command -v apt-get >/dev/null 2>&1; then vyssh_root apt-get update && vyssh_root apt-get install -y --no-install-recommends ${packages.apt};`,
    `elif command -v dnf >/dev/null 2>&1; then vyssh_root dnf install -y ${packages.dnf};`,
    `elif command -v yum >/dev/null 2>&1; then vyssh_root yum install -y ${packages.yum};`,
    `elif command -v apk >/dev/null 2>&1; then vyssh_root apk add --no-cache ${packages.apk};`,
    `elif command -v pacman >/dev/null 2>&1; then vyssh_root pacman -S --noconfirm ${packages.pacman};`,
    `elif command -v brew >/dev/null 2>&1; then brew install ${packages.brew};`,
    `else printf '%s\\n' '[vyssh] No supported package manager found'; exit 127; fi`
  ].join("\n");
  const dockerService = runtime === "docker" ? [
    "printf '%s\\n' '[vyssh] Starting Docker service...'",
    "if command -v systemctl >/dev/null 2>&1; then vyssh_root systemctl start docker || printf '%s\\n' '[vyssh] Could not start Docker with systemctl';",
    "elif command -v service >/dev/null 2>&1; then vyssh_root service docker start || printf '%s\\n' '[vyssh] Could not start Docker with service';",
    "elif command -v rc-service >/dev/null 2>&1; then vyssh_root rc-service docker start || printf '%s\\n' '[vyssh] Could not start Docker with rc-service';",
    "else printf '%s\\n' '[vyssh] No supported service manager found for Docker'; fi"
  ] : [];
  const dependencyInstall = installText
    ? [
        "printf '%s\\n' '[vyssh] Installing project dependencies...'",
        `sh -c ${shellQuote(installText)}`
      ]
    : ["printf '%s\\n' '[vyssh] Install command is empty, skipping dependency install'"];
  const pythonEnvironment = runtime === "python"
    ? ['if [ -x .venv/bin/python ]; then export PATH="$PWD/.venv/bin:$PATH"; fi']
    : [];

  return [
    "set -eu",
    `if ! ${changeDirectory}; then printf '%s\\n' '[vyssh] Working directory not found'; exit 1; fi`,
    "printf '%s\\n' \"[vyssh] Working directory: $PWD\"",
    "vyssh_root() {",
    "  if [ \"$(id -u)\" -eq 0 ]; then \"$@\"; return $?; fi",
    "  if ! command -v sudo >/dev/null 2>&1; then printf '%s\\n' '[vyssh] Runtime install requires root or sudo' >&2; return 127; fi",
    "  if sudo -n true >/dev/null 2>&1; then sudo -n \"$@\"; else sudo -S -p '__VYSSH_NEEDS_INPUT__' \"$@\"; fi",
    "}",
    `if ${spec.check} >/dev/null 2>&1; then printf '%s\\n' '[vyssh] ${spec.label} already installed'; else`,
    `  printf '%s\\n' '[vyssh] Installing ${spec.label}...'`,
    `  ${install.split("\n").join("\n  ")}`,
    "fi",
    ...dockerService,
    ...dependencyInstall,
    ...pythonEnvironment,
    `printf '%s\\n' '[vyssh] Starting ${spec.label}...'`,
    `exec sh -c ${shellQuote(command)}`
  ].join("\n");
}

function createState(hostId) {
  return {
    hostId,
    runtime: "",
    command: "",
    installCommand: "",
    running: false,
    inputRequired: false,
    inputType: "text",
    interactiveInput: false,
    cwd: ".",
    stream: null,
    logs: [],
    partial: "",
    promptBuffer: ""
  };
}

class RuntimeManager {
  constructor() {
    this.states = new Map();
  }

  stateFor(hostId) {
    if (!this.states.has(hostId)) this.states.set(hostId, createState(hostId));
    return this.states.get(hostId);
  }

  appendText(state, value) {
    const text = String(value || "").replace(/__VYSSH_NEEDS_INPUT__/g, "sudo password: ").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    const lines = `${state.partial}${text}`.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    state.partial = lines.pop();
    for (const line of lines) state.logs.push(`[vyssh] ${line}`);
    if (state.logs.length > MAX_LOG_LINES) state.logs.splice(0, state.logs.length - MAX_LOG_LINES);

    const promptText = `${state.promptBuffer}${text}`.slice(-512).replace(/__VYSSH_NEEDS_INPUT__/g, "Password required");
    state.promptBuffer = promptText;
    const passwordPrompt = /(?:password|passphrase|verification code)\s*:\s*$/i.test(promptText);
    const otherPrompt = /[([]\s*[yn]\s*\/\s*[yn]\s*[)\]]\s*:?\s*$/i.test(promptText)
      || /(?:enter|input|type|provide|choose|select|masukkan|ketik|pilih|isi)\s+[^:\r\n]{1,80}:\s*$/i.test(promptText)
      || /(?:continue|proceed|confirm|overwrite|lanjutkan|setuju)[^\r\n]{0,80}\?\s*$/i.test(promptText);
    if (passwordPrompt || otherPrompt) {
      state.inputRequired = true;
      state.inputType = passwordPrompt ? "password" : "text";
      if (state.partial) {
        state.logs.push(`[vyssh] ${state.partial}`);
        state.partial = "";
      }
    }
  }

  snapshot(hostId) {
    const state = this.stateFor(hostId);
    const logs = state.logs.slice();
    if (state.partial) logs.push(`[vyssh] ${state.partial}`);
    return {
      hostId,
      runtime: state.runtime,
      command: state.command,
      installCommand: state.installCommand,
      cwd: state.cwd,
      running: state.running,
      inputRequired: state.inputRequired,
      inputType: state.inputType,
      interactiveInput: state.interactiveInput,
      logs
    };
  }

  async start(hostId, sshManager, runtime, command, { restart = false, cwd = ".", installCommand, interactiveInput = false } = {}) {
    if (!RUNTIMES[runtime]) throw new Error("Choose a supported runtime type");
    const runCommand = String(command || "").trim();
    if (!runCommand || runCommand.length > 1000 || /[\0\r\n]/.test(runCommand)) {
      throw new Error("Run command must be a single line of 1,000 characters or fewer");
    }
    const rawWorkingDirectory = String(cwd || ".");
    if (/[\0\r\n]/.test(rawWorkingDirectory)) {
      throw new Error("Working directory must be a single line of 512 characters or fewer");
    }
    const workingDirectory = rawWorkingDirectory.trim();
    if (!workingDirectory || workingDirectory.length > 512) {
      throw new Error("Working directory must be a single line of 512 characters or fewer");
    }
    const installText = installCommand === undefined ? RUNTIMES[runtime].defaultInstallCommand : String(installCommand).trim();
    if (/[\0\r\n]/.test(installText) || installText.length > 1000) {
      throw new Error("Install command must be a single line of 1,000 characters or fewer");
    }

    const previous = this.states.get(hostId);
    if (previous?.running) {
      if (!restart) throw new Error("Runtime is already running; use Restart");
      await this.stop(hostId);
    }

    const state = createState(hostId);
    state.runtime = runtime;
    state.command = runCommand;
    state.installCommand = installText;
    state.cwd = workingDirectory;
    state.interactiveInput = interactiveInput === true;
    this.states.set(hostId, state);

    const client = sshManager.ensureConnected();
    await new Promise((resolve, reject) => {
      client.exec(buildRuntimeCommand(runtime, runCommand, workingDirectory, installText), { pty: false }, (error, stream) => {
        if (error) return reject(error);
        state.stream = stream;
        state.running = true;
        stream.on("data", (data) => this.appendText(state, data.toString()));
        stream.stderr?.on("data", (data) => this.appendText(state, data.toString()));
        stream.on("error", (streamError) => {
          this.appendText(state, `\n${streamError.message || "Runtime stream error"}\n`);
          state.running = false;
          state.inputRequired = false;
        });
        stream.on("close", (code, signal) => {
          if (state.partial) {
            state.logs.push(`[vyssh] ${state.partial}`);
            state.partial = "";
          }
          state.running = false;
          state.inputRequired = false;
          state.stream = null;
          this.appendText(state, `\nProcess exited (${signal || code || 0})\n`);
        });
        resolve();
      });
    }).catch((error) => {
      state.running = false;
      this.appendText(state, `\n${error.message || "Failed to start runtime"}\n`);
      throw error;
    });

    return this.snapshot(hostId);
  }

  async stop(hostId) {
    const state = this.states.get(hostId);
    if (!state?.running || !state.stream) return;
    const stream = state.stream;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        state.running = false;
        resolve();
      };
      const timer = setTimeout(() => {
        try { stream.destroy(); } catch (_) {}
        finish();
      }, 2000);
      stream.once("close", finish);
      try { stream.signal("TERM"); } catch (_) { try { stream.end(); } catch (_) {} }
    });
  }

  sendInput(hostId, value) {
    const state = this.states.get(hostId);
    const input = String(value || "");
    if (!state?.running || !state.stream || (!state.inputRequired && !state.interactiveInput)) {
      throw new Error("No runtime input is currently requested");
    }
    if (!input || input.length > 1024 || /[\0\r\n]/.test(input)) throw new Error("Input must be a single line of 1,024 characters or fewer");
    state.inputRequired = false;
    state.inputType = "text";
    state.promptBuffer = "";
    state.stream.write(`${input}\n`);
    return this.snapshot(hostId);
  }

  clearLogs(hostId) {
    const state = this.stateFor(hostId);
    state.logs = [];
    state.partial = "";
    return this.snapshot(hostId);
  }

  appendExternal(hostId, value) {
    const state = this.stateFor(hostId);
    this.appendText(state, value);
    if (state.partial) {
      state.logs.push(`[vyssh] ${state.partial}`);
      state.partial = "";
    }
    return this.snapshot(hostId);
  }

  async closeHost(hostId) {
    await this.stop(hostId);
    this.states.delete(hostId);
  }
}

module.exports = { RuntimeManager, RUNTIMES, buildRuntimeCommand };