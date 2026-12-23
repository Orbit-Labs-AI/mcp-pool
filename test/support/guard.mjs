import net from "node:net";

function isLoopback(host) {
  const name = String(host ?? "localhost")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    name === "0.0.0.0" ||
    /^127\./.test(name) ||
    /^::ffff:127\./.test(name)
  );
}

/** host and port, or path, of the arguments of net.Socket#connect, including net.connect's normalized form. */
function connectTarget(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object") return { path: first.path, host: first.host, port: first.port };
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return { host: typeof args[1] === "string" ? args[1] : "localhost", port: Number(first) };
  }
  return typeof first === "string" ? { path: first } : {};
}

/** Allow loopback servers and Unix sockets only; any other connection fails before DNS. */
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const target = connectTarget(args);
  if (target.path || isLoopback(target.host)) return connect.apply(this, args);
  const error = new Error(
    `Tests may not use the network: ${target.host}:${target.port ?? ""} was blocked. Use a loopback server or a stub.`,
  );
  error.code = "ERR_TEST_NETWORK_BLOCKED";
  process.nextTick(() => this.destroy(error));
  return this;
};
