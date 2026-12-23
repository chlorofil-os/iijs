// A cycle that only import types close: gamma -> delta -> gamma.
export type Gamma = { delta?: import("../delta/index.js").Delta };
