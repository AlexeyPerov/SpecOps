/**
 * Quick Open query parsing: `name:line` and `name:line:column` jump straight
 * to a position in the chosen file (as in other editors). The location suffix
 * is stripped before fuzzy ranking so it does not affect which files match.
 */

export interface QuickOpenQuery {
  /** Text used for file ranking (location suffix removed). */
  text: string;
  /** 1-based target line, when the query ends with `:line`. */
  line: number | null;
  /** 1-based target column, when the query ends with `:line:column`. */
  column: number | null;
}

const LOCATION_SUFFIX = /:(\d+)(?::(\d+))?:?\s*$/;

export function parseQuickOpenQuery(query: string): QuickOpenQuery {
  const match = LOCATION_SUFFIX.exec(query);
  if (!match) {
    return { text: query, line: null, column: null };
  }
  const line = Number(match[1]);
  const column = match[2] === undefined ? null : Number(match[2]);
  return {
    text: query.slice(0, match.index),
    line: line > 0 ? line : null,
    column: column !== null && column > 0 ? column : null,
  };
}
