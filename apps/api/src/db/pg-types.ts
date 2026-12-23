import pg from 'pg';

// Return exact text for types whose JS defaults lose information or shift with the server
// time zone: numeric (money numeric(12,2), rates numeric(7,3)) and int8 would become floats /
// lossy numbers, timestamptz / timestamp / date would become Date objects, interval an object.
// Call once at process start, before the first query.
const identity = (v: string) => v;

export function configurePgTypes(): void {
  const { types } = pg;
  types.setTypeParser(types.builtins.NUMERIC, identity);
  types.setTypeParser(types.builtins.INT8, identity);
  types.setTypeParser(types.builtins.TIMESTAMPTZ, identity);
  types.setTypeParser(types.builtins.TIMESTAMP, identity);
  types.setTypeParser(types.builtins.DATE, identity);
  types.setTypeParser(types.builtins.INTERVAL, identity);
}
