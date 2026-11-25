// app.cjs — Passenger startup wrapper for claude4spec
const path = require('node:path');

// Passenger może startować z innego cwd; wymuś katalog appki, żeby .claude4spec/
// powstało tutaj, a nie w losowym miejscu.
process.chdir(__dirname);

// Tryb prod => serwuje zbudowany dist/client; nigdy nie próbuj otwierać przeglądarki.
process.env.NODE_ENV = 'production';

// claude4spec czyta flagi z process.argv (Passenger nie podaje żadnych).
// --mode prod: statyczny dist/client; --no-open: bez spawnu przeglądarki;
// --create-project: rejestruje ten katalog jako projekt.
// Numer portu jest nieistotny — Passenger przechwytuje server.listen().
process.argv = [
  process.argv[0],
  path.join(__dirname, 'app.cjs'),
  '--mode', 'prod',
  '--no-open',
  '--create-project',
];

import(require.resolve('@inharness-ai/claude4spec/dist/bin/claude4spec.js'))
  .catch((err) => {
    console.error('claude4spec failed to start under Passenger:', err);
    process.exit(1);
  });
