import { join } from 'node:path';

// Shared by the browser and the backend. Edit public/persian-names.js.
const shared = require(join(process.cwd(), 'public', 'persian-names.js')) as {
  transliteratePersianName: (input?: string | null) => string;
};

export const transliteratePersianName = shared.transliteratePersianName;
