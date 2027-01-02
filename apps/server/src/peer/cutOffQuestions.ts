/** What the user is asked before something that can leave machines unable to reach each other. */

const list = (names: ReadonlyArray<string>) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Null when it could not be read. */
const linkedToo = (linked: ReadonlyArray<string> | null) =>
  linked === null
    ? " T3 Code could not read which ones are linked."
    : linked.length === 0
      ? ""
      : ` This can include ${list(linked)}.`;

export const unlinkQuestion = (label: string) =>
  `Remove the link to ${label}? Agents here can then no longer reach ${label}, and settings, threads and updates stop going there from this machine. To link it again, you need a new pairing code from ${label}.`;

export const THIS_MACHINE = "this machine";

export const updateQuestion = (machines: ReadonlyArray<string>, stopRunningWork: boolean) => {
  const one = machines.length === 1;
  const it = one ? machines[0]! : "it";
  return [
    `Update T3 Code on ${list(machines)}, and restart it${one ? "" : " there"}?`,
    `Until ${one ? "it" : "each"} is back, no other machine or device can reach ${it}.`,
    ...(stopRunningWork ? ["This stops the work running there."] : []),
    `If ${one ? "it" : "one"} does not come back, open T3 Code on ${one ? it : "that machine"} itself.`,
  ].join(" ");
};

export const networkAccessQuestion = (on: boolean, linked: ReadonlyArray<string> | null) =>
  on
    ? "Turn on network access? The T3 Code app restarts. Devices on your network can then reach it, and connect with a pairing link."
    : `Turn off network access? The T3 Code app restarts. Devices and linked machines that reach this one over your network then no longer can.${linkedToo(linked)} To get back in, use this machine itself and turn network access on again.`;

export const connectOffQuestion = (linked: ReadonlyArray<string> | null) =>
  `Turn off T3 Connect here? Devices and linked machines that reach this one through T3 Connect then no longer can.${linkedToo(linked)} To get back in, use this machine itself, or your own network if it reaches T3 Code.`;

const reaching = (linked: ReadonlyArray<string> | null) =>
  linked === null ? "machines linked to this one" : list(linked);

export const restartQuestion = (linked: ReadonlyArray<string> | null) =>
  `Restart T3 Code on this machine? Until it is back, ${reaching(linked)} cannot reach it. If it does not come back, start it on this machine itself.`;

export const stopQuestion = (linked: ReadonlyArray<string> | null) =>
  `Remove T3 Code's background service from this machine? After that, ${reaching(linked)} can no longer reach it. To get back in, use this machine itself.`;

export const routesOffQuestion =
  (routes: ReadonlyArray<"T3 Connect" | "access over your network">) =>
  (linked: ReadonlyArray<string> | null) =>
    `Turn off ${list(routes)} on this machine? Whatever reaches it that way then no longer can, which can include ${reaching(linked)}. To get back in, use this machine itself and run \`t3 up\` again.`;

export const revokeQuestion = (label: string) =>
  `End the access ${label} has to this machine? If it is a linked machine, agents, settings, threads and updates from there then no longer reach this one. To link it again, you need a new pairing code from this machine.`;
