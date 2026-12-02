import path from "node:path";

// Virtual filesystem paths must be constructed by the same path dialect passed
// to the production VM. No actual user trust store is read or modified.
export function trustStore(systemKeys = "", pins = {}, pathApi = path) {
  const home = pathApi.join(pathApi.sep, "home", "test");
  const knownHostsFile = pathApi.join(home, ".ssh", "known_hosts");
  const pinsFile = pathApi.join(home, "pins.json");
  const files = new Map([[knownHostsFile, systemKeys], [pinsFile, JSON.stringify(pins)]]);
  return { home, knownHostsFile, pinsFile, files, pathApi };
}
