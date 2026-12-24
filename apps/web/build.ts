// `bunx nx build @mediaapp/web`: the app in `dist`, its id in `build-id` at
// the root of the repository, where the API looks for it.
import { buildWeb } from "./src/build-web.ts";

await buildWeb({ idFile: new URL("../../build-id", import.meta.url) });
