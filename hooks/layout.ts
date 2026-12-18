// A terminal cell is about twice as tall as wide: two columns per row.
const ASPECT = 2;
const MIN_COLUMNS = 36;
const MIN_ROWS = 6;

export type Grid = { columns: number; rows: number };

// The columns and rows of a grid for `count` sessions in `width` x `height`
// that keep each cell closest to square, and no narrower or lower than the
// minimum while a smaller grid can fit.
export const grid = (count: number, width: number, height: number): Grid => {
  let best: Grid = { columns: 1, rows: Math.max(1, count) };
  let bestSide = -1;
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.max(1, Math.ceil(count / columns));
    const cellWidth = Math.floor(width / columns);
    const cellHeight = Math.floor(height / rows);
    const fits = cellWidth >= MIN_COLUMNS && cellHeight >= MIN_ROWS;
    const side = Math.min(cellWidth / ASPECT, cellHeight) + (fits ? 1000 : 0);
    if (side > bestSide) {
      best = { columns, rows };
      bestSide = side;
    }
  }

  return best;
};

// Cuts text into rows of at most `width` characters, so a cell can count
// its rows before drawing: at the last space that fits, else mid-word for a
// word longer than the row. shortcut: one column per character, wide (CJK,
// emoji) characters overflow and get truncated; measure them if that shows.
export const wrap = (text: string, width: number): string[] => {
  const size = Math.max(1, width);
  const rows: string[] = [];
  let rest = [...text];
  while (rest.length > size) {
    const space = rest.lastIndexOf(' ', size);
    const cut = space > 0 ? space : size;
    rows.push(rest.slice(0, cut).join(''));
    rest = rest.slice(space > 0 ? cut + 1 : cut);
  }

  return rest.length > 0 || rows.length === 0 ? [...rows, rest.join('')] : rows;
};
