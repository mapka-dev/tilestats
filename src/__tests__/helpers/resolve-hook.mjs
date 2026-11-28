import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    console.log(`RESOLVED ${result.url}`);
    return result;
  },
});
