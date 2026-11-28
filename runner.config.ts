import { spawnTask } from "@chyzwar/runner";

spawnTask("lint", "yarn", ["eslint"]);
spawnTask("lint:fix", "yarn", ["eslint", "--fix"]);
spawnTask("build", "yarn", ["tsc", "--build"]);
spawnTask("build:watch", "yarn", ["tsc", "--build", "--watch", "--preserveWatchOutput"]);
