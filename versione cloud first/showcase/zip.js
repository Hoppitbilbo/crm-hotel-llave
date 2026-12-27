import { strToU8, zipSync } from "fflate";
export const zip = files => zipSync(Object.fromEntries(files.map(([name, text]) => [name, strToU8(text)])));
