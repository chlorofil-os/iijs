// AP-02 db: public interface (specs/16 "## AP-02"). The only way to reach PostgreSQL.
export { DbConstraintError, createDb } from "./transaction.js";
export type { Actor, ActorKind, Database, Db, ReadonlyDb } from "./transaction.js";
