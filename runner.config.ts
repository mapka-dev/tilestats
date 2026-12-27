import { spawnTask } from "@chyzwar/runner";

spawnTask("build", "yarn", ["tsc", "--build"]);
spawnTask("build:watch", "yarn", ["tsc", "--build", "--watch", "--preserveWatchOutput"]);
