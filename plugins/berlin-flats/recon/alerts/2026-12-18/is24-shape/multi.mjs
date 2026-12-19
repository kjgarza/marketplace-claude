// usage: node multi.mjs <tol> plz... -> {pts, len, shape}: IS24 shape of several postcode polygons joined with ';'
import { execFileSync } from "node:child_process";
const [tol, ...plzs] = process.argv.slice(2);
const lines = execFileSync("node", [new URL("./plzshape.mjs", import.meta.url).pathname, tol, ...plzs], { encoding: "utf8" }).trim().split("\n").map(JSON.parse);
const raw = lines.map(l => Buffer.from(l.shape.replace(/_/g, "+").replace(/-/g, "/").replace(/\./g, "="), "base64").toString()).join(";");
const shape = Buffer.from(raw).toString("base64").replace(/\+/g, "_").replace(/\//g, "-").replace(/=/g, ".");
console.log(JSON.stringify({ n: lines.length, pts: lines.reduce((s, l) => s + l.pts, 0), len: shape.length, shape }));
