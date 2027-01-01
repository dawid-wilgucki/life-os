// @life-os/shared-types
// Shared domain interfaces used by both the Angular frontend and the Worker API.
// Keep these framework-agnostic (no Angular / Hono / Supabase imports).

// ============================================================================
// Common
// ============================================================================

/** Uniform error body returned by the API on non-2xx responses. */
export interface ApiError {
  error: string;
  detail?: string;
}

/** ISO-8601 timestamp string, e.g. "2026-06-14T09:30:00Z". */
export type IsoDateTime = string;
/** Calendar date string, e.g. "2026-06-14". */
export type IsoDate = string;

// ============================================================================
// Auth
// ============================================================================

export interface AuthStatus {
  authenticated: boolean;
  email?: string;
  /** Google scopes currently granted. */
  scopes?: string[];
}

/** Returned by the OAuth callback (also delivered to the SPA via URL fragment). */
export interface SessionResponse {
  token: string;
  email: string;
}

// ============================================================================
// Tasks (Google Tasks + local UI metadata)
// ============================================================================

export type TaskStatus = 'needsAction' | 'completed';

export interface Task {
  id: string;
  title: string;
  notes?: string;
  status: TaskStatus;
  /** RFC3339, date-only granularity in Google Tasks. */
  due?: IsoDateTime;
  completed?: IsoDateTime;
  position?: string;
  parent?: string;
  updated?: IsoDateTime;
}

export interface TaskList {
  id: string;
  title: string;
  updated?: IsoDateTime;
}

/** Extra UI data we keep in Supabase, keyed by the Google task-list id. */
export interface TaskListMeta {
  googleListId: string;
  color: string | null;
  pinned: boolean;
  sortOrder: number | null;
}

/** A task list joined with its local UI metadata (frontend convenience shape). */
export interface TaskListWithMeta extends TaskList {
  meta?: TaskListMeta;
}

export interface CreateTaskInput {
  title: string;
  notes?: string;
  due?: IsoDateTime;
}

export interface UpdateTaskInput {
  title?: string;
  notes?: string;
  status?: TaskStatus;
  due?: IsoDateTime | null;
}

// ============================================================================
// Calendar (Google Calendar)
// ============================================================================

export interface CalendarEvent {
  id: string;
  summary: string;
  description?: string;
  location?: string;
  /** ISO datetime for timed events, or date string for all-day events. */
  start: IsoDateTime | IsoDate;
  end: IsoDateTime | IsoDate;
  allDay: boolean;
  htmlLink?: string;
}

export interface CreateEventInput {
  summary: string;
  description?: string;
  location?: string;
  start: IsoDateTime | IsoDate;
  end: IsoDateTime | IsoDate;
  allDay?: boolean;
  /** Defaults to 'primary'. Pass the Google Calendar ID to write to a shared calendar. */
  calendarId?: string;
}

export type UpdateEventInput = Partial<CreateEventInput>;

// ============================================================================
// Inbox (GTD capture)
// ============================================================================

export type InboxSource = 'web' | 'telegram';
export type InboxStatus = 'new' | 'archived' | 'converted';

export interface InboxItem {
  id: string;
  text: string;
  source: InboxSource;
  status: InboxStatus;
  capturedAt: IsoDateTime;
}

export interface CreateInboxInput {
  text: string;
  source?: InboxSource;
}

/** Triage action applied to an inbox item. */
export type InboxTriage =
  | { action: 'archive' }
  | { action: 'convert_task'; listId: string; due?: IsoDateTime }
  | { action: 'convert_event'; start: IsoDateTime; end: IsoDateTime };

// ============================================================================
// Investments (read-only, proxied from external Workers)
// ============================================================================

export interface GoldStatus {
  /** PLN per gram (NBP cena). */
  pricePerGram: number;
  /** PLN per troy ounce (pricePerGram × 31.1035). */
  pricePerOz: number;
  /** Date of the NBP quotation, e.g. "2026-06-28". */
  date: IsoDate;
}

export type InvestmentPreset = 'gold' | 'long-term' | 'gem' | 'portfolios';
export type InvestmentRange = '1m' | '3m' | '6m' | '1y' | '3y' | '5y' | 'max';
export type InvestmentChartType = 'line' | 'candlestick';

export interface MarketChartPoint {
  date: IsoDate;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  adjustedClose: number | null;
  volume: number | null;
}

export interface MarketChartSeries {
  symbol: string;
  name: string;
  currency: string;
  unit?: string;
  source: string;
  delayed: boolean;
  points: MarketChartPoint[];
}

export interface MarketChartResponse {
  series: MarketChartSeries[];
  errors: Array<{ symbol: string; error: string }>;
  /** Symbols served from the last successful fetch because the provider is failing right now. */
  stale?: string[];
}

export interface MarketSymbolSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  source: string;
}

export interface InvestmentChartPreferences {
  activePreset: InvestmentPreset;
  range: InvestmentRange;
  chartType: InvestmentChartType;
  normalized: boolean;
  showSma20: boolean;
  showSma50: boolean;
  customFrom?: IsoDate;
  customTo?: IsoDate;
  selectedSymbols: Record<InvestmentPreset, string[]>;
  /** The strategy ETF the user holds now; the GEM ranking compares it with the leader. */
  gemHolding?: string;
}

/** Contract for the deferred myfund integration; values will power its cards and pie chart. */
export interface MyfundPortfolioValue {
  name: string;
  value: number;
  currency: string;
  asOf: IsoDate;
  /** Current PLN value when NBP provides an FX rate for the portfolio currency. */
  valuePln?: number | null;
}

export interface MyfundPortfolioSummary {
  configured: boolean;
  /** Names of the Worker secrets that still have to be set. */
  missingSecrets?: string[];
  portfolios: MyfundPortfolioValue[];
  source: 'myfund' | null;
  errors?: Array<{ name: string; error: string }>;
}

// --- Gold on-demand check (port of gold-tracker /check) ---
export interface GoldOffer {
  title: string;
  price: number;
  grams: number | null;
  /** % premii wg NumiTracker (over_spot). */
  overSpot: number;
  /** (price/grams/spot - 1)*100; null gdy brak wagi lub spotu. */
  premiumVsNbpPct: number | null;
  dealer: string | null;
  numiUrl: string;
  dealerUrl: string | null;
}

export interface GoldCheckResult {
  maxPrice: number;
  maxPremium: number | null;
  spotPlnPerGram: number | null;
  count: number;
  /** Pełna lista, posortowana rosnąco po overSpot. */
  offers: GoldOffer[];
  /** Dalsze strony wyników się nie wczytały; oferty z najniższą premią są w komplecie. */
  partial?: boolean;
}

export interface GoldAnalysisResult {
  analysis: string;
}

// ============================================================================
// Wardrobe (read-only from Google Drive JSON)
// ============================================================================

export type WardrobeSection =
  | 'gora'
  | 'dol'
  | 'buty'
  | 'bielizna_i_dodatki'
  | 'silownia';

export type WardrobeSeason = 'wiosna' | 'lato' | 'jesien' | 'zima' | 'caloroczny';
export type WardrobeCondition = 'nowe' | 'uzywane' | 'vintage';

export interface WardrobeItem {
  id: string;
  nazwa: string;
  section: WardrobeSection;
  /** Drive file name of the photo; resolved to an id by the photo proxy. */
  nazwaPlikuDrive?: string;
  /** Convenience URL the frontend can use directly: /api/wardrobe/photo/:fileId. */
  photoUrl?: string;
  kolor?: string;
  rozmiar?: string;
  marka?: string;
  material?: string;
  sezon?: WardrobeSeason;
  stan?: WardrobeCondition;
  notatki?: string;
  [extra: string]: unknown;
}

/** Payload accepted by POST /api/wardrobe/item (id is generated server-side). */
export interface CreateWardrobeItemInput {
  section: WardrobeSection;
  nazwa: string;
  nazwaPlikuDrive?: string;
  kolor?: string;
  rozmiar?: string;
  marka?: string;
  material?: string;
  sezon?: WardrobeSeason;
  stan?: WardrobeCondition;
  notatki?: string;
}

export type Wardrobe = Record<WardrobeSection, WardrobeItem[]>;

// ============================================================================
// Trips
// ============================================================================

export type TripSource = 'manual' | 'gmail';

export interface Trip {
  id: string;
  fromLoc: string;
  toLoc: string;
  departureAt: IsoDateTime;
  arrivalAt?: IsoDateTime;
  carrier?: string;
  trainNumber?: string;
  seat?: string;
  source: TripSource;
  rawEmailId?: string;
  createdAt: IsoDateTime;
}

export interface CreateTripInput {
  fromLoc: string;
  toLoc: string;
  departureAt: IsoDateTime;
  arrivalAt?: IsoDateTime;
  carrier?: string;
  trainNumber?: string;
  seat?: string;
}

// ============================================================================
// Home maintenance
// ============================================================================

export type MaintenanceCategory = 'ogrod' | 'dom' | 'auto';

export interface MaintenanceItem {
  id: string;
  name: string;
  category: MaintenanceCategory;
  nextDue: IsoDate;
  intervalDays: number;
  googleEventId?: string;
  reminderSent: boolean;
  createdAt: IsoDateTime;
}

export interface CreateMaintenanceInput {
  name: string;
  category: MaintenanceCategory;
  nextDue: IsoDate;
  intervalDays: number;
  mirrorToCalendar?: boolean;
}

// ============================================================================
// Habits
// ============================================================================

export interface Habit {
  id: string;
  name: string;
  icon: string;
  active: boolean;
  createdAt: IsoDateTime;
}

export interface HabitCheck {
  id: string;
  habitId: string;
  date: IsoDate;
}

/** Frontend shape: a habit enriched with streak info + today's state. */
export interface HabitWithStreak extends Habit {
  checkedToday: boolean;
  currentStreak: number;
  longestStreak: number;
  /** Monday..Sunday of the current week; true if checked that day. */
  weeklyChecks: boolean[];
}

export interface CreateHabitInput {
  name: string;
  icon: string;
}

// ============================================================================
// Subscriptions
// ============================================================================

export type BillingCycle = 'monthly' | 'yearly' | 'weekly';

export interface Subscription {
  id: string;
  name: string;
  costPln: number;
  billingCycle: BillingCycle;
  renewalDate?: IsoDate;
  color?: string;
  icon?: string;
  createdAt: IsoDateTime;
}

export interface CreateSubscriptionInput {
  name: string;
  costPln: number;
  billingCycle: BillingCycle;
  renewalDate?: IsoDate;
  color?: string;
  icon?: string;
}

// ============================================================================
// Movies (watchlist with an embedded player)
// ============================================================================

export type MovieStatus = 'to_watch' | 'watching' | 'watched';

export interface Movie {
  id: string;
  title: string;
  status: MovieStatus;
  /** Page the film was saved from. Saving it again refreshes the links. */
  pageUrl?: string;
  /** Player address shown in an iframe. */
  embedUrl?: string;
  posterUrl?: string;
  /** Where the user stopped in a series. */
  season?: number;
  episode?: number;
  /** The title in TMDB that this film was matched with. */
  tmdbType?: TmdbType;
  tmdbId?: number;
  details?: MovieDetails;
  /** All saved players. The links and the episode above come from the first one. */
  videos: MovieVideo[];
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export type TmdbType = 'movie' | 'tv';

/** Film details from TMDB. Images are paths; see tmdbImage in the frontend. */
export interface MovieDetails {
  originalTitle?: string;
  year?: number;
  /** Minutes; for a series, of one episode. */
  runtime?: number;
  overview?: string;
  genres: string[];
  /** 0 to 10. */
  rating?: number;
  /** For a series, its creators. */
  directors: string[];
  cast: { name: string; character?: string; photo?: string }[];
  poster?: string;
  backdrop?: string;
  seasons?: { number: number; name: string; episodes: number }[];
}

/** A search result to choose from. */
export interface TmdbHit {
  tmdbType: TmdbType;
  tmdbId: number;
  title: string;
  originalTitle?: string;
  year?: number;
  poster?: string;
}

export type MatchMovieInput = Pick<TmdbHit, 'tmdbType' | 'tmdbId'>;

/** The player of a film (no season and episode) or of one episode. */
export interface MovieVideo {
  id: string;
  season?: number;
  episode?: number;
  pageUrl?: string;
  embedUrl?: string;
  /** Where to resume, in seconds. */
  position: number;
  /** Length in seconds. */
  duration?: number;
  lastPlayedAt?: IsoDateTime;
  watchedAt?: IsoDateTime;
}

export interface UpdateVideoInput {
  season?: number;
  episode?: number;
  watched?: boolean;
}

/** An episode in TMDB, whether it has a saved player or not. */
export interface Episode {
  number: number;
  name: string;
  overview?: string;
  /** Minutes. */
  runtime?: number;
  airDate?: IsoDate;
  /** A frame from the episode, as a path like the other images. */
  still?: string;
}

/** In seconds. With the duration, the start is skipped and the end means watched. */
export interface SaveProgressInput {
  position: number;
  duration?: number;
  /** When it was read, in ms since 1970. A save that arrives late loses to a newer one. */
  at?: number;
}

/** Needs at least one of pageUrl / embedUrl. All URLs must be https. */
export interface SaveMovieInput {
  title: string;
  pageUrl?: string;
  embedUrl?: string;
  posterUrl?: string;
  season?: number;
  episode?: number;
  /** Add the video to this film or series instead of creating a new entry. */
  movieId?: string;
}

export interface UpdateMovieInput {
  title?: string;
  status?: MovieStatus;
  season?: number | null;
  episode?: number | null;
}

// ============================================================================
// Books (shelf; the files live on Google Drive)
// ============================================================================

export type BookFormat = 'pdf' | 'epub' | 'mobi';

export interface Book {
  id: string;
  title: string;
  format: BookFormat;
  sizeBytes: number;
  /** The cover itself comes from GET /api/books/:id/cover. */
  hasCover: boolean;
  /** Percent read; 100 = finished. */
  progress: number;
  position?: BookPosition;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** Where the reader opens the book: a section (PDF: a page) and a place in it. */
export interface BookPosition {
  index: number;
  /** 0 = its start, 1 = its end. */
  anchor: number;
}

export interface BookShelf {
  driveConnected: boolean;
  books: Book[];
}

export interface StartUploadInput {
  title: string;
  format: BookFormat;
  sizeBytes: number;
}

/** Covers are small base64 JPEGs, without the data: prefix. */
export interface SaveBookInput {
  title: string;
  format: BookFormat;
  /** Google Drive id of the uploaded file. */
  fileId: string;
  cover?: string;
}

export interface UpdateBookInput {
  title?: string;
  cover?: string;
  progress?: number;
  position?: BookPosition;
}

// ============================================================================
// Lists (Google Keep-style pinned lists)
// ============================================================================

export interface List {
  id: string;
  title: string;
  pinned: boolean;
  type: 'list' | 'note';
  content?: string;
  orderIndex: number;
  /** Locked lists cannot be deleted (only their items can change). */
  locked: boolean;
  /** 'google_tasks' lists mirror the user's default Google Tasks list. */
  source: 'local' | 'google_tasks';
  createdAt: IsoDateTime;
}

export interface ListItem {
  id: string;
  listId: string;
  text: string;
  checked: boolean;
  sortOrder: number;
  createdAt: IsoDateTime;
}

export interface ListWithItems extends List {
  items: ListItem[];
}

export interface CreateListItemInput {
  text: string;
}

// ============================================================================
// Meal Plan (AI-generated 7-day plan)
// ============================================================================

export interface MealDay {
  day_id: number;
  day_name: string;
  meal_name: string;
  prep_time_min: number;
  is_batch_leftover: boolean;
  tags: string[];
  recipe_steps: string[];
}

export interface MealPlan {
  meal_plan: MealDay[];
  generatedAt: IsoDateTime;
}

// ============================================================================
// Wardrobe Suggestion (AI-powered, KV-cached)
// ============================================================================

export interface WardrobeSuggestion {
  item: string;
  reason: string;
  category: WardrobeSection;
  cached: boolean;
}

// ============================================================================
// Shopping list generation result
// ============================================================================

export interface ShoppingListResult {
  added: number;
  skipped: number;
}

// ============================================================================
// Outfit Suggestion (AI-powered, KV-cached daily)
// ============================================================================

export interface OutfitSuggestion {
  top: string;
  bottom: string;
  shoes: string;
  note: string;
  temp_range: string;
  cached?: boolean;
}

// ============================================================================
// Day Plan (AI-powered, KV-cached hourly)
// ============================================================================

export interface DayPlanAlert {
  /** 'warning' for things that look missing or need checking. */
  type: string;
  message: string;
}

export interface DayPlanItem {
  order: number;
  type: 'task' | 'habit' | 'alert';
  title: string;
  duration_min: number;
  reason: string;
  source: 'google_tasks' | 'habit_tracker' | 'ai_generated' | string;
}

export interface DayPlan {
  /** HH:MM the plan was generated. */
  generated_at: string;
  summary: string;
  alerts: DayPlanAlert[];
  plan: DayPlanItem[];
  cached?: boolean;
}

// ============================================================================
// Life Profile
// ============================================================================

export interface LifeProfile {
  sections: Record<string, string>;
  updated_at: string | null;
}

// ============================================================================
// Chat (AI assistant with live context + actions)
// ============================================================================

export type ChatRole = 'user' | 'model';

export interface ChatMessage {
  role: ChatRole;
  text: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
}

export interface ChatResponse {
  reply: string;
  actions_taken: string[];
  /** Which AI model wrote the reply. */
  model: string;
}

// ============================================================================
// Job Search
// ============================================================================

export type JobSource = 'justjoin' | 'nofluffjobs' | 'remotive';

export interface JobOffer {
  id: string;
  title: string;
  company: string;
  salary_from: number | null;
  salary_to: number | null;
  currency: string | null;
  url: string;
  source: JobSource;
  location: string | null;
  remote: boolean;
  created_at: string;
  dismissed: boolean;
}

// ============================================================================
// Solar (Solarman PV inverter)
// ============================================================================

export type SolarStatus = 'online' | 'offline' | 'alarm' | 'unknown';

/** Live data of ONE inverter (one PV installation). */
export interface SolarInverterData {
  /** Stable id of the installation from the API config, e.g. "inst1". */
  id: string;
  /** Display label, e.g. "Instalacja 1". */
  label: string;
  /** Installed PV capacity in kWp (from API config, not from Solarman). */
  ratedKwp: number;
  /** false when this inverter could not be read (the numeric fields are then 0). */
  ok: boolean;
  /** Instantaneous AC output power, in watts (APo_t1). */
  powerNow: number;
  /** Energy generated today, in kWh (Etdy_ge1). */
  energyToday: number;
  /** Lifetime energy generated, in kWh (Et_ge0). */
  energyTotal: number;
  status: SolarStatus;
  /** Radiator temperature, in °C (T_RDT1). */
  temperature: number;
  /** PV1 DC voltage, in volts (DV1). */
  pvVoltage: number;
  /** PV1 DC current, in amperes (DC1). */
  pvCurrent: number;
  /** Total DC power of all strings, in watts (DP1 + DP2). */
  pvPower: number;
  /** PV2 (second MPPT) DC voltage, in volts (DV2); 0 when the inverter has one string. */
  pv2Voltage: number;
  /** PV2 DC current, in amperes (DC2). */
  pv2Current: number;
  /** PV2 DC power, in watts (DP2). */
  pv2Power: number;
  /** Solarman collectionTime, unix seconds. */
  collectionTime: number;
  updatedAt: IsoDateTime;
}

/** Sum over all inverters that could be read. */
export interface SolarTotals {
  /** Combined AC power, in watts. */
  powerNow: number;
  /** Combined energy generated today, in kWh. */
  energyToday: number;
  /** Combined lifetime energy, in kWh. */
  energyTotal: number;
  /** Combined installed capacity of all installations, in kWp. */
  ratedKwp: number;
  /** Aggregate status: alarm > offline (all) > online (any) > unknown. */
  status: SolarStatus;
}

/** Response of GET /api/solar/current. */
export interface SolarCurrentData {
  inverters: SolarInverterData[];
  total: SolarTotals;
  updatedAt: IsoDateTime;
}

export type SolarRange = 'day' | 'month' | 'year' | 'total';

/** Production of ONE installation in the asked period. */
export interface SolarHistorySeries {
  id: string;
  /** Plant name from Solarman (the config label when it is not known). */
  name: string;
  ratedKwp: number;
  /** false when this installation could not be read. */
  ok: boolean;
  /**
   * day: x = minute of the day in Poland, value = power in W;
   * month, year, total: x = day, month or year, value = energy in kWh.
   */
  points: { x: number; value: number }[];
  /** Energy of the whole period, in kWh; null when not known. */
  energy: number | null;
}

/** Response of GET /api/solar/history. */
export interface SolarHistory {
  range: SolarRange;
  /** "2026-12-26", "2026-12", "2026", or "" for all the years. */
  date: string;
  series: SolarHistorySeries[];
}

/** Raw data point from Solarman currentData (diagnostic endpoint). */
export interface SolarRawDataPoint {
  key: string;
  name: string;
  value: string;
  unit: string | null;
}

/** Response of GET /api/solar/debug — raw dataList per inverter, to verify key names. */
export interface SolarDebugInverter {
  id: string;
  sn: string;
  ok: boolean;
  deviceState: number | null;
  collectionTime: number | null;
  dataList: SolarRawDataPoint[];
}

/** Result of forcing a Solarman token refresh (token stays server-side in KV). */
export interface SolarTokenRefreshResult {
  success: boolean;
  expiresIn: number;
}

// ============================================================================
// Shelly (urządzenia smart home przez Shelly Cloud)
// ============================================================================

/** Co oznacza „pracuje”: stan wyjścia albo pobór mocy (np. bojler w gniazdku). */
export type ShellyActivitySignal = 'output' | 'power';

/** Harmonogram oczekiwanej pracy (ISO dni tygodnia: 1 = pn … 7 = nd). */
export type ShellySchedule =
  | {
      type: 'runs';
      days: number[];
      /** Punkt odniesienia startu: wschód / zachód słońca albo stała godzina `time` (HH:MM). */
      at: 'sunrise' | 'sunset' | 'time';
      time?: string;
      offset_min?: number;
      duration_min: number;
      tolerance_min?: number;
    }
  | { type: 'night'; tolerance_min?: number };

/** Nadpisania progów alertów (shelly_devices.alerts). */
export interface ShellyAlertSettings {
  voltage?: boolean;
  voltage_min?: number;
  voltage_max?: number;
  device_errors?: boolean;
  max_run_min?: number;
  min_run_wh?: number;
}

/** Znormalizowany odczyt jednego urządzenia (Gen1 / Gen2+). */
export interface ShellyReading {
  output: boolean | null;
  apowerW: number | null;
  voltageV: number | null;
  currentA: number | null;
  freqHz: number | null;
  /** Narastający licznik energii, Wh. */
  energyTotalWh: number | null;
  /** Temperatura modułu Shelly (nie urządzenia odbiorczego). */
  tempC: number | null;
  rssi: number | null;
  uptimeS: number | null;
  /** Błędy zgłaszane przez urządzenie (overpower, overtemp, …). */
  errors: string[];
  /** Co ostatnio przełączyło wyjście (init, loopback = harmonogram, button, cloud, …). */
  source: string | null;
  timerStartedAt: number | null;
  timerDurationS: number | null;
}

export interface ShellyPeriod {
  id: string;
  deviceId: string;
  /** true: powtarza się co roku (startMd/endMd), false: jednorazowo (startsOn/endsOn). */
  recurring: boolean;
  startMd?: string;
  endMd?: string;
  startsOn?: IsoDate;
  endsOn?: IsoDate;
  alertOnActivity: boolean;
  note?: string;
}

export interface ShellyRun {
  start: IsoDateTime;
  end: IsoDateTime;
  energyWh: number | null;
  avgW: number | null;
  /** true gdy początek znany dokładnie (webhook / timer urządzenia). */
  exact: boolean;
}

export interface ShellyDeviceState {
  online: boolean;
  output: boolean | null;
  active: boolean;
  reading: ShellyReading | null;
  lastReportAt?: IsoDateTime;
  lastSeenOnlineAt?: IsoDateTime;
  offlineSince?: IsoDateTime;
  activeSince?: IsoDateTime;
  lastActiveAt?: IsoDateTime;
  lastRun?: ShellyRun;
  fwVersion?: string;
  fwUpdate?: string;
}

export interface ShellyScheduleInfo {
  description: string;
  nextRunAt?: IsoDateTime;
  sunrise?: IsoDateTime;
  sunset?: IsoDateTime;
}

export interface ShellyDevice {
  id: string;
  name: string;
  icon: string;
  modelCode?: string;
  gen?: number;
  channel: number;
  hasPowerMeter: boolean;
  activitySignal: ShellyActivitySignal;
  activePowerMinW: number;
  nominalPowerW?: number;
  offlineAfterHours: number;
  schedule?: ShellySchedule;
  alerts: ShellyAlertSettings;
  enabled: boolean;
  sortOrder: number;
  periods: ShellyPeriod[];
  state: ShellyDeviceState | null;
  /** Trwający okres przerwy (alerty wyłączone). */
  activeBreak: ShellyPeriod | null;
  /** Ostatni dzień trwającej przerwy. */
  breakUntil?: IsoDate;
  scheduleInfo?: ShellyScheduleInfo;
}

export type ShellyAlertRule =
  | 'api'
  | 'offline'
  | 'device_error'
  | 'voltage'
  | 'break_activity'
  | 'schedule'
  | 'missed_run'
  | 'run_too_long';

export interface ShellyAlert {
  id: string;
  deviceId?: string;
  deviceName?: string;
  rule: ShellyAlertRule;
  severity: 'critical' | 'warning';
  message: string;
  resolveMessage?: string;
  openedAt: IsoDateTime;
  resolvedAt?: IsoDateTime;
  resolution?: 'normal' | 'break' | 'disabled';
  notifiedOpenAt?: IsoDateTime;
}

export interface ShellyHealth {
  configured: boolean;
  lastSuccessAt?: IsoDateTime;
  lastAttemptAt?: IsoDateTime;
  consecutiveFailures: number;
  lastError?: string;
  quietFrom: string;
  quietTo: string;
}

export interface ShellyOverview {
  devices: ShellyDevice[];
  openAlerts: ShellyAlert[];
  recentAlerts: ShellyAlert[];
  health: ShellyHealth;
}

export type ShellyRange = '24h' | '30d' | '12m';

export interface ShellySeriesPoint {
  start: IsoDateTime;
  /** Zużycie w kubełku (Wh); null = brak danych. */
  wh: number | null;
  source: 'own' | 'cloud' | 'mixed' | 'estimate' | null;
  /** Czas pracy w kubełku (h); null = brak danych. */
  activeHours: number | null;
  inBreak: boolean;
}

export interface ShellySeries {
  deviceId: string;
  range: ShellyRange;
  bucket: 'hour' | 'day' | 'month';
  points: ShellySeriesPoint[];
  totalWh: number | null;
  totalActiveHours: number | null;
  /** true gdy wh to szacunek (moc nominalna × czas pracy). */
  estimated: boolean;
}

export interface CreateShellyDeviceInput {
  id: string;
  name: string;
  icon?: string;
  hasPowerMeter?: boolean;
  activitySignal?: ShellyActivitySignal;
  nominalPowerW?: number | null;
}

export interface UpdateShellyDeviceInput {
  name?: string;
  icon?: string;
  hasPowerMeter?: boolean;
  activitySignal?: ShellyActivitySignal;
  activePowerMinW?: number;
  nominalPowerW?: number | null;
  offlineAfterHours?: number;
  enabled?: boolean;
}

export interface CreateShellyPeriodInput {
  recurring: boolean;
  startMd?: string;
  endMd?: string;
  startsOn?: IsoDate;
  endsOn?: IsoDate;
  alertOnActivity?: boolean;
  note?: string;
}

// ============================================================================
// Camera
// ============================================================================

/** Lets the browser open the video straight from the bridge at home. */
export interface CameraSession {
  baseUrl: string;
  /** Valid for two minutes; needed only to connect. */
  token: string;
}
