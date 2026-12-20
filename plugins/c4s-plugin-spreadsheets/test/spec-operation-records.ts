/**
 * 2.2.18 — the `spec-operation` records this package owns: the operations of
 * its `spreadsheet-tools` server, as the release returns them, in the fields a
 * catalog row answers for.
 *
 * WHERE THESE LIVE, AND WHY NOT IN THE HOST'S LIST. The plugin registers TOOLS,
 * not records: each tool declares only its class through
 * `mcpTool(..., operationClass)` (M13 `yyq2ywp9`), and nothing in the package
 * carries a catalog row. The records themselves are owned by the type's page in
 * the `plugins` root and tagged with the server (`srv-spreadsheet-tools`, M43
 * `p3th8bt4` — "the tag goes where it has a consumer"), so they are kept here,
 * next to the package they describe, and NOT among the host's records in
 * `tests/helpers/spec-operation-records.ts`, whose whole-catalogue tests hold
 * every row against the host catalog. The list covers all eight
 * `spreadsheet-tools` operations; `test/mcp.test.ts` holds it equal to the
 * server's registered tools.
 *
 * The records are copied, not derived from the code, so the registered tools
 * are held against the specification (`test/mcp.test.ts`).
 */

export type RecordChannel = 'direct' | 'via' | 'n/a' | 'poza katalogiem';

export interface PluginSpecOperationRecord {
  slug: string;
  nazwa: string;
  /** Owner tag — for a plugin server, `srv-{server}`. */
  tags: string[];
  zasieg: 'project' | 'workspace';
  mediacja: 'direct' | 'agent-mediated' | 'human-mediated';
  /** A plugin's operation always has `entities` as its subject (M43 `l3route0`). */
  przedmiot: 'entities';
  /** A plugin's declaration knows no `dispatch` (M43 `l3route0`). */
  dzialanie: 'read' | 'write';
  cele: ReadonlyArray<{ dzialanie: 'read' | 'write'; parametr: string; przedmiot: string }>;
  towarzyszy: string | null;
  internal: RecordChannel;
  cli: RecordChannel;
  mcp: RecordChannel;
  rest: RecordChannel;
  powody: Partial<Record<'internal' | 'cli' | 'mcp' | 'rest' | 'guard' | 'krotnosc', string>>;
  adresowanie: string;
  krotnosc: 'jedno-celowa' | 'wielo-celowa';
  efekty: Array<'brak' | 'plik' | 'db' | 'ui-notify'>;
  idempotencja: 'tak' | 'nie' | 'warunkowa';
  opisTresci: 'dosłowny' | 'różnicowy' | 'obydwa' | 'n/d';
  reguly: Array<{ id: string; wykluczenie?: string }>;
  kodyBledow: string[];
  /** mcp-tool slugs per agentic channel. */
  narzedzia: Partial<Record<'internal' | 'mcp', string[]>>;
  /** endpoint slugs the `rest` channel renders through — the host's generic proxy. */
  restEndpoints: string[];
  podsumowanie: string;
  zachowanie: string;
}

/** The owner tag of every record of this package. */
export const SPREADSHEET_TOOLS_TAG = 'srv-spreadsheet-tools';

export const SPREADSHEET_OPERATION_RECORDS: readonly PluginSpecOperationRecord[] = [
  {
    slug: 'get-overview',
    nazwa: 'get_overview',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'read',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard: 'nie zapisuje',
      krotnosc: 'przegląd dotyczy jednego arkusza, wskazanego slugiem',
    },
    adresowanie: 'slug arkusza',
    krotnosc: 'jedno-celowa',
    efekty: ['brak'],
    idempotencja: 'tak',
    opisTresci: 'n/d',
    reguly: [
      { id: 'echo-free', wykluczenie: 'nie mutuje' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-get-overview'], mcp: ['spreadsheet-tools-get-overview'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie:
      'Zwraca tani przegląd arkusza: wymiary, flagi nagłówków i etykiety obwodu, bez treści ciała siatki.',
    zachowanie:
      'Jest jedynym źródłem etykiet obwodu — rekord odczytu encji niesie wymiary i flagi, ale nie treść komórek. Wymiary pochodzą z metadanych arkusza, a nie z położenia zapisanych komórek, więc puste wiersze na końcu są stanem legalnym. Dyscyplina pracy z arkuszem to przegląd najpierw, zakresy potem.',
  },
  {
    slug: 'get-range',
    nazwa: 'get_range',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'read',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard: 'nie zapisuje',
      krotnosc: 'okno jest jednym prostokątem w jednym arkuszu',
    },
    adresowanie: 'slug arkusza plus okno `(r1,c1)–(r2,c2)`',
    krotnosc: 'jedno-celowa',
    efekty: ['brak'],
    idempotencja: 'tak',
    opisTresci: 'n/d',
    reguly: [
      { id: 'echo-free', wykluczenie: 'nie mutuje' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-get-range'], mcp: ['spreadsheet-tools-get-range'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Zwraca prostokątne okno komórek arkusza, z indeksami 1-based i inkluzywnymi.',
    zachowanie:
      'Zwrotka jest gęstą siatką odtworzoną z rzadkiego indeksu komórek: komórka bez zapisu wraca jako pusty string. Okno powyżej 10000 komórek jest odrzucane, żeby jedno wywołanie nie stało się odczytem całego arkusza. Okno wychodzące poza wymiary arkusza odrzuca walidacja wejścia.',
  },
  {
    slug: 'set-cell',
    nazwa: 'set_cell',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'write',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard:
        'zapis adresuje komórkę współrzędnymi, a nie stan arkusza, i daje ten sam wynik niezależnie od wcześniejszej treści komórki',
      krotnosc: 'zapis dotyczy jednej komórki jednego arkusza',
    },
    adresowanie: 'slug arkusza plus komórka `(r,c)`',
    krotnosc: 'jedno-celowa',
    efekty: ['plik', 'db', 'ui-notify'],
    idempotencja: 'tak',
    opisTresci: 'dosłowny',
    reguly: [
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-set-cell'], mcp: ['spreadsheet-tools-set-cell'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Zapisuje wartość pojedynczej komórki arkusza.',
    zachowanie:
      'Pusty string usuwa komórkę z rzadkiego indeksu, więc po zapisie komórka pusta i komórka nieistniejąca są tym samym stanem. Współrzędna poza bieżącymi wymiarami arkusza jest odrzucana — wymiar rośnie wyłącznie jawnie, przez wstawienie wiersza albo kolumny. Zwrotka jest potwierdzeniem, nie odesłaną siatką. Treść komórek idzie wyłącznie tą drogą i drogą zapisu okna; metadane i tożsamość arkusza — wyłącznie przez generyczny CRUD encji.',
  },
  {
    slug: 'set-range',
    nazwa: 'set_range',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'write',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard:
        'zapis adresuje komórki współrzędnymi, a nie stan arkusza, i daje ten sam wynik niezależnie od wcześniejszej treści bloku',
      krotnosc: 'blok jest jednym prostokątem w jednym arkuszu',
    },
    adresowanie: 'slug arkusza plus róg bloku `(r1,c1)`',
    krotnosc: 'jedno-celowa',
    efekty: ['plik', 'db', 'ui-notify'],
    idempotencja: 'tak',
    opisTresci: 'dosłowny',
    reguly: [
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-set-range'], mcp: ['spreadsheet-tools-set-range'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Zapisuje prostokątny blok komórek arkusza, zakotwiczony lewym górnym rogiem, wierszami.',
    zachowanie:
      'Rozmiar bloku wynika z kształtu przekazanych wartości, nie z osobno podanych granic. Każdy pusty string czyści swoją komórkę. Odmowa jest całościowa: jedna współrzędna poza bieżącymi wymiarami wycofuje cały blok, więc operacja nie zostawia zapisu częściowego. Zwrotka jest potwierdzeniem, nie odesłaną siatką.',
  },
  {
    slug: 'insert-row',
    nazwa: 'insert_row',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'write',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard: 'operacja zmienia strukturę siatki pozycją, a nie treścią, i nie przyjmuje hasha encji',
      krotnosc: 'wstawienie dotyczy jednego wiersza jednego arkusza',
    },
    adresowanie: 'slug arkusza plus pozycja wiersza `at`',
    krotnosc: 'jedno-celowa',
    efekty: ['plik', 'db', 'ui-notify'],
    idempotencja: 'nie',
    opisTresci: 'n/d',
    reguly: [
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-insert-row'], mcp: ['spreadsheet-tools-insert-row'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Wstawia pusty wiersz na wskazanej pozycji, przesuwając dalsze wiersze w dół.',
    zachowanie:
      'Zwiększa liczbę wierszy i przesuwa numerację wierszy w rzadkim indeksie komórek; wstawiony wiersz nie materializuje żadnej komórki. Współrzędne komórek nie są stabilne między wywołaniami: w serii wstawień wołający przelicza pozycje po każdym kroku albo wstawia od największej pozycji w dół. Zwrotka niesie nową liczbę wierszy.',
  },
  {
    slug: 'insert-column',
    nazwa: 'insert_column',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'write',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard: 'operacja zmienia strukturę siatki pozycją, a nie treścią, i nie przyjmuje hasha encji',
      krotnosc: 'wstawienie dotyczy jednej kolumny jednego arkusza',
    },
    adresowanie: 'slug arkusza plus pozycja kolumny `at`',
    krotnosc: 'jedno-celowa',
    efekty: ['plik', 'db', 'ui-notify'],
    idempotencja: 'nie',
    opisTresci: 'n/d',
    reguly: [
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-insert-column'], mcp: ['spreadsheet-tools-insert-column'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Wstawia pustą kolumnę na wskazanej pozycji, przesuwając dalsze kolumny w prawo.',
    zachowanie:
      'Zwiększa liczbę kolumn i przesuwa numerację kolumn w rzadkim indeksie komórek; wstawiona kolumna nie materializuje żadnej komórki. Współrzędne komórek nie są stabilne między wywołaniami. Kolumna wstawiona przed pierwszą przesuwa etykiety obwodu, więc arkusz z kolumną nagłówkową traci zgodność nagłówków z treścią, a operacja tego rozjazdu nie zgłasza. Zwrotka niesie nową liczbę kolumn.',
  },
  {
    slug: 'delete-row',
    nazwa: 'delete_row',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'write',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard: 'operacja zmienia strukturę siatki pozycją, a nie treścią, i nie przyjmuje hasha encji',
      krotnosc: 'usunięcie dotyczy jednego wiersza jednego arkusza',
    },
    adresowanie: 'slug arkusza plus pozycja wiersza `at`',
    krotnosc: 'jedno-celowa',
    efekty: ['plik', 'db', 'ui-notify'],
    idempotencja: 'nie',
    opisTresci: 'n/d',
    reguly: [
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-delete-row'], mcp: ['spreadsheet-tools-delete-row'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Usuwa wiersz wraz z jego komórkami, przesuwając dalsze wiersze w górę.',
    zachowanie:
      'Kasuje komórki wiersza z rzadkiego indeksu, zmniejsza liczbę wierszy i przesuwa numerację dalszych wierszy. Niszczy treść bez podania jej wartości: trybu podglądu nie ma, a zwrotka nie niesie usuniętej treści — odzyskanie idzie przez historię wersji encji. Współrzędne komórek nie są stabilne między wywołaniami. Zwrotka niesie nową liczbę wierszy.',
  },
  {
    slug: 'delete-column',
    nazwa: 'delete_column',
    tags: [SPREADSHEET_TOOLS_TAG],
    zasieg: 'project',
    mediacja: 'direct',
    przedmiot: 'entities',
    dzialanie: 'write',
    cele: [],
    towarzyszy: null,
    internal: 'direct',
    cli: 'n/a',
    mcp: 'direct',
    rest: 'direct',
    powody: {
      cli: 'Powierzchnia typo-specyficzna; generyczne komendy encji `c4s` są wyłącznie odczytem rekordu i nie niosą operacji typu.',
      guard: 'operacja zmienia strukturę siatki pozycją, a nie treścią, i nie przyjmuje hasha encji',
      krotnosc: 'usunięcie dotyczy jednej kolumny jednego arkusza',
    },
    adresowanie: 'slug arkusza plus pozycja kolumny `at`',
    krotnosc: 'jedno-celowa',
    efekty: ['plik', 'db', 'ui-notify'],
    idempotencja: 'nie',
    opisTresci: 'n/d',
    reguly: [
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ],
    kodyBledow: ['NOT_FOUND', 'VALIDATION'],
    narzedzia: { internal: ['spreadsheet-tools-delete-column'], mcp: ['spreadsheet-tools-delete-column'] },
    restEndpoints: ['post-api-entities-type-tools-tool'],
    podsumowanie: 'Usuwa kolumnę wraz z jej komórkami, przesuwając dalsze kolumny w lewo.',
    zachowanie:
      'Kasuje komórki kolumny z rzadkiego indeksu, zmniejsza liczbę kolumn i przesuwa numerację dalszych kolumn. Niszczy treść bez podglądu i bez odesłania jej w zwrotce — odzyskanie idzie przez historię wersji encji. Przy włączonej kolumnie nagłówkowej usunięcie pierwszej kolumny kasuje etykiety obwodu, a flaga zostaje włączona. Współrzędne komórek nie są stabilne między wywołaniami. Zwrotka niesie nową liczbę kolumn.',
  },
];

/** The record of one operation by its canonical name; throws when the package has none. */
export function requireSpreadsheetRecord(nazwa: string): PluginSpecOperationRecord {
  const record = SPREADSHEET_OPERATION_RECORDS.find((r) => r.nazwa === nazwa);
  if (!record) throw new Error(`no spec-operation record for spreadsheet-tools.${nazwa}`);
  return record;
}
