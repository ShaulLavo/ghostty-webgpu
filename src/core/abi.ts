export const enum GhosttyResult {
  Success = 0,
  OutOfMemory = -1,
  InvalidValue = -2,
  OutOfSpace = -3,
  NoValue = -4,
  IoError = -5,
  LimitExceeded = -6,
}

export const enum CellData {
  Wide = 3,
}

export const enum RowData {
  Wrap = 1,
  WrapContinuation = 2,
}

export const enum CellWide {
  Narrow = 0,
  Wide = 1,
  SpacerTail = 2,
  SpacerHead = 3,
}

export const enum KeyAction {
  Release = 0,
  Press = 1,
  Repeat = 2,
}

export const enum KeyModifier {
  Shift = 1 << 0,
  Control = 1 << 1,
  Alt = 1 << 2,
  Super = 1 << 3,
  CapsLock = 1 << 4,
  NumLock = 1 << 5,
  ShiftSide = 1 << 6,
  ControlSide = 1 << 7,
  AltSide = 1 << 8,
  SuperSide = 1 << 9,
}

export const enum PhysicalKey {
  Unidentified = 0,
  Backquote = 1,
  Backslash = 2,
  BracketLeft = 3,
  BracketRight = 4,
  Comma = 5,
  Digit0 = 6,
  Digit1 = 7,
  Digit2 = 8,
  Digit3 = 9,
  Digit4 = 10,
  Digit5 = 11,
  Digit6 = 12,
  Digit7 = 13,
  Digit8 = 14,
  Digit9 = 15,
  Equal = 16,
  IntlBackslash = 17,
  IntlRo = 18,
  IntlYen = 19,
  A = 20,
  B = 21,
  C = 22,
  D = 23,
  E = 24,
  F = 25,
  G = 26,
  H = 27,
  I = 28,
  J = 29,
  K = 30,
  L = 31,
  M = 32,
  N = 33,
  O = 34,
  P = 35,
  Q = 36,
  R = 37,
  S = 38,
  T = 39,
  U = 40,
  V = 41,
  W = 42,
  X = 43,
  Y = 44,
  Z = 45,
  Minus = 46,
  Period = 47,
  Quote = 48,
  Semicolon = 49,
  Slash = 50,
  AltLeft = 51,
  AltRight = 52,
  Backspace = 53,
  CapsLock = 54,
  ContextMenu = 55,
  ControlLeft = 56,
  ControlRight = 57,
  Enter = 58,
  MetaLeft = 59,
  MetaRight = 60,
  ShiftLeft = 61,
  ShiftRight = 62,
  Space = 63,
  Tab = 64,
  Convert = 65,
  KanaMode = 66,
  NonConvert = 67,
  Delete = 68,
  End = 69,
  Help = 70,
  Home = 71,
  Insert = 72,
  PageDown = 73,
  PageUp = 74,
  ArrowDown = 75,
  ArrowLeft = 76,
  ArrowRight = 77,
  ArrowUp = 78,
  NumLock = 79,
  Numpad0 = 80,
  Numpad1 = 81,
  Numpad2 = 82,
  Numpad3 = 83,
  Numpad4 = 84,
  Numpad5 = 85,
  Numpad6 = 86,
  Numpad7 = 87,
  Numpad8 = 88,
  Numpad9 = 89,
  NumpadAdd = 90,
  NumpadBackspace = 91,
  NumpadClear = 92,
  NumpadClearEntry = 93,
  NumpadComma = 94,
  NumpadDecimal = 95,
  NumpadDivide = 96,
  NumpadEnter = 97,
  NumpadEqual = 98,
  NumpadMemoryAdd = 99,
  NumpadMemoryClear = 100,
  NumpadMemoryRecall = 101,
  NumpadMemoryStore = 102,
  NumpadMemorySubtract = 103,
  NumpadMultiply = 104,
  NumpadParenLeft = 105,
  NumpadParenRight = 106,
  NumpadSubtract = 107,
  NumpadSeparator = 108,
  NumpadUp = 109,
  NumpadDown = 110,
  NumpadRight = 111,
  NumpadLeft = 112,
  NumpadBegin = 113,
  NumpadHome = 114,
  NumpadEnd = 115,
  NumpadInsert = 116,
  NumpadDelete = 117,
  NumpadPageUp = 118,
  NumpadPageDown = 119,
  Escape = 120,
  F1 = 121,
  F2 = 122,
  F3 = 123,
  F4 = 124,
  F5 = 125,
  F6 = 126,
  F7 = 127,
  F8 = 128,
  F9 = 129,
  F10 = 130,
  F11 = 131,
  F12 = 132,
  F13 = 133,
  F14 = 134,
  F15 = 135,
  F16 = 136,
  F17 = 137,
  F18 = 138,
  F19 = 139,
  F20 = 140,
  F21 = 141,
  F22 = 142,
  F23 = 143,
  F24 = 144,
  F25 = 145,
  Fn = 146,
  FnLock = 147,
  PrintScreen = 148,
  ScrollLock = 149,
  Pause = 150,
  BrowserBack = 151,
  BrowserFavorites = 152,
  BrowserForward = 153,
  BrowserHome = 154,
  BrowserRefresh = 155,
  BrowserSearch = 156,
  BrowserStop = 157,
  Eject = 158,
  LaunchApp1 = 159,
  LaunchApp2 = 160,
  LaunchMail = 161,
  MediaPlayPause = 162,
  MediaSelect = 163,
  MediaStop = 164,
  MediaTrackNext = 165,
  MediaTrackPrevious = 166,
  Power = 167,
  Sleep = 168,
  AudioVolumeDown = 169,
  AudioVolumeMute = 170,
  AudioVolumeUp = 171,
  WakeUp = 172,
  Copy = 173,
  Cut = 174,
  Paste = 175,
}

export const enum MouseAction {
  Press = 0,
  Release = 1,
  Motion = 2,
}

export const enum MouseButton {
  Unknown = 0,
  Left = 1,
  Right = 2,
  Middle = 3,
  Four = 4,
  Five = 5,
  Six = 6,
  Seven = 7,
  Eight = 8,
  Nine = 9,
  Ten = 10,
  Eleven = 11,
}

export const enum MouseEncoderOption {
  Event = 1,
  Format = 2,
  Size = 3,
  AnyButtonPressed = 4,
  TrackLastCell = 5,
}

export const enum FocusEvent {
  Gained = 0,
  Lost = 1,
}

export const enum TerminalMode {
  CursorKeys = 1,
  Autowrap = 7,
  GraphemeClustering = 2027,
  SynchronizedOutput = 2026,
  Origin = 6,
  LeftRightMargin = 69,
  FocusEvent = 1004,
  MouseAlternateScroll = 1007,
  BracketedPaste = 2004,
  ColorSchemeReport = 2031,
}

export const enum PointTag {
  Active = 0,
  Viewport = 1,
  Screen = 2,
  History = 3,
}

export const enum ScrollViewportTag {
  Top = 0,
  Bottom = 1,
  Delta = 2,
  Row = 3,
  DeltaPrompt = 4,
}

export const enum TerminalCursorStyle {
  Bar = 0,
  Block = 1,
  Underline = 2,
  BlockHollow = 3,
}

export const enum TerminalScreen {
  Primary = 0,
  Alternate = 1,
}

export const enum FormatterFormat {
  Plain = 0,
  Vt = 1,
  Html = 2,
}

export const enum FormatterOption {
  Emit = 1,
  Unwrap = 2,
  Trim = 3,
  Selection = 4,
}

export const enum SnapshotDecoderOption {
  MaxContinuationBytes = 1,
  RetainContinuation = 2,
}

export const enum SelectionOrder {
  Forward = 0,
}

export const enum SelectionGestureBehavior {
  Cell = 0,
  Word = 1,
  Line = 2,
}

export const enum SelectionGestureAutoscroll {
  None = 0,
  Up = 1,
  Down = 2,
}

export const enum SelectionGestureData {
  ClickCount = 1,
  Dragged = 2,
  Autoscroll = 3,
  Behavior = 4,
  Anchor = 5,
}

export const enum SelectionGestureEventType {
  Press = 0,
  Release = 1,
  Drag = 2,
  AutoscrollTick = 3,
  DeepPress = 4,
}

export const enum SelectionGestureEventOption {
  Ref = 1,
  Position = 2,
  RepeatDistance = 3,
  TimeNanoseconds = 4,
  RepeatIntervalNanoseconds = 5,
  WordBoundaryCodepoints = 6,
  Behaviors = 7,
  Rectangle = 8,
  Geometry = 9,
  Viewport = 10,
}

export const enum ColorScheme {
  Light = 0,
  Dark = 1,
}

export const enum ClipboardLocation {
  Standard = 0,
  Selection = 1,
  Primary = 2,
}

export const enum ClipboardWriteResult {
  Success = 0,
  Denied = 1,
  Unsupported = 2,
  Busy = 3,
  InvalidData = 4,
  IoError = 5,
}

export const enum TerminalBoundary {
  Ground = 1,
}

export const enum TerminalOption {
  Userdata = 1,
  WritePty = 2,
  Bell = 3,
  Enquiry = 4,
  Xtversion = 5,
  TitleChanged = 6,
  Size = 7,
  ColorScheme = 8,
  DeviceAttributes = 9,
  Title = 10,
  Pwd = 11,
  ColorForeground = 12,
  ColorBackground = 13,
  ColorCursor = 14,
  ColorPalette = 15,
  KittyImageStorageLimit = 16,
  KittyImageMediumFile = 17,
  KittyImageMediumTempFile = 18,
  KittyImageMediumSharedMemory = 19,
  ApcMaxBytes = 20,
  ApcMaxBytesKitty = 21,
  Selection = 22,
  DefaultCursorStyle = 23,
  DefaultCursorBlink = 24,
  GlyphProtocol = 25,
  PwdChanged = 26,
  ClipboardWrite = 27,
  ScrollbackMaxBytes = 28,
  ScrollbackMaxLines = 29,
  DesktopNotification = 30,
  ProgressReport = 31,
  ContinuationMaxBytes = 32,
  TitleReport = 33,
  ModeDefault = 34,
  Mode = 35,
  UnknownSequence = 36,
  UnknownMaxBytes = 37,
  TerminfoName = 38,
  RenderHold = 42,
}

export const enum TerminalData {
  Columns = 1,
  Rows = 2,
  CursorX = 3,
  CursorY = 4,
  CursorPendingWrap = 5,
  ActiveScreen = 6,
  CursorVisible = 7,
  KittyKeyboardFlags = 8,
  Scrollbar = 9,
  CursorStyle = 10,
  MouseTracking = 11,
  Title = 12,
  Pwd = 13,
  TotalRows = 14,
  ScrollbackRows = 15,
  WidthPixels = 16,
  HeightPixels = 17,
  ColorForeground = 18,
  ColorBackground = 19,
  ColorCursor = 20,
  ColorPalette = 21,
  ColorForegroundDefault = 22,
  ColorBackgroundDefault = 23,
  ColorCursorDefault = 24,
  ColorPaletteDefault = 25,
  Selection = 31,
  ViewportActive = 32,
  VtProcessingError = 33,
  ScrollbackMaxBytes = 34,
  ScrollbackMaxLines = 35,
  ContinuationMaxBytes = 36,
  Mode = 37,
  VtGround = 38,
  CursorAtPrompt = 39,
}

export const enum RenderStateData {
  Columns = 1,
  Rows = 2,
  Dirty = 3,
  RowIterator = 4,
  Cursor = 18,
}

export const enum RenderStateCursorVisualStyle {
  Bar = 0,
  Block = 1,
  Underline = 2,
  BlockHollow = 3,
}

export const enum RenderStateOption {
  Dirty = 1,
}

export const enum RenderStateRowData {
  Dirty = 1,
  Cells = 3,
}

export const enum RenderStateRowOption {
  Dirty = 1,
}

export const enum RenderStateCellData {
  Raw = 1,
  Style = 2,
  GraphemesLength = 3,
  GraphemesBuffer = 4,
  BackgroundColor = 5,
  ForegroundColor = 6,
  Selected = 7,
  HasStyling = 8,
  GraphemesUtf8 = 9,
}

export const enum RenderStateDirty {
  False = 0,
  Partial = 1,
  Full = 2,
}

export const enum SystemOption {
  DecodePng = 2,
}

export interface GhosttyWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory
  __indirect_function_table: WebAssembly.Table
  ghostty_alloc(allocator: number, length: number): number
  ghostty_free(allocator: number, pointer: number, length: number): void
  ghostty_type_json(): number
  ghostty_wasm_alloc_opaque(): number
  ghostty_wasm_free_opaque(pointer: number): void
  ghostty_wasm_alloc(length: number): number
  ghostty_wasm_free(pointer: number, length: number): void
  ghostty_wasm_take_opaque(pointer: number): number
  ghostty_unicode_codepoint_width(codepoint: number): number
  ghostty_unicode_grapheme_width(codepoints: number, length: number, width: number): number
  ghostty_cell_get(cell: bigint, data: number, out: number): number
  ghostty_row_get(row: bigint, data: number, out: number): number
  ghostty_grid_ref_cell(ref: number, outCell: number): number
  ghostty_grid_ref_row(ref: number, outRow: number): number
  ghostty_grid_ref_graphemes(
    ref: number,
    buffer: number,
    capacity: number,
    outLength: number,
  ): number
  ghostty_terminal_new(
    allocator: number,
    outTerminal: number,
    columns: number,
    rows: number,
  ): number
  ghostty_terminal_free(terminal: number): void
  ghostty_terminal_reset(terminal: number): void
  ghostty_terminal_resize(
    terminal: number,
    columns: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): number
  ghostty_terminal_set(terminal: number, option: number, value: number): number
  ghostty_terminal_get(terminal: number, data: number, out: number): number
  ghostty_terminal_get_multi(
    terminal: number,
    count: number,
    keys: number,
    values: number,
    outWritten: number,
  ): number
  ghostty_terminal_vt_write(terminal: number, data: number, length: number): void
  ghostty_terminal_vt_write_until(
    terminal: number,
    data: number,
    length: number,
    boundaries: number,
    outStop: number,
  ): number
  ghostty_terminal_continuation_buf(
    terminal: number,
    buffer: number,
    length: number,
    outWritten: number,
  ): number
  ghostty_terminal_scroll_viewport(terminal: number, viewport: number): number
  ghostty_terminal_grid_ref(terminal: number, point: number, outRef: number): number
  ghostty_terminal_grid_ref_track(terminal: number, point: number, outRef: number): number
  ghostty_tracked_grid_ref_free(ref: number): void
  ghostty_tracked_grid_ref_point(ref: number, tag: number, outPoint: number): number
  ghostty_tracked_grid_ref_set(ref: number, terminal: number, point: number): number
  ghostty_terminal_point_from_grid_ref(
    terminal: number,
    ref: number,
    tag: number,
    outPoint: number,
  ): number
  ghostty_terminal_select_all(terminal: number, outSelection: number): number
  ghostty_search_new(allocator: number, outSearch: number, terminal: number): number
  ghostty_search_free(search: number): void
  ghostty_search_set(search: number, option: number, value: number): number
  ghostty_search_get(search: number, data: number, value: number): number
  ghostty_search_feed(search: number): number
  ghostty_search_tick(search: number, outStatus: number): number
  ghostty_search_select_next(search: number): number
  ghostty_search_select_prev(search: number): number
  ghostty_formatter_terminal_new(allocator: number, outFormatter: number, terminal: number): number
  ghostty_formatter_free(formatter: number): void
  ghostty_formatter_set(formatter: number, option: number, value: number): number
  ghostty_formatter_format_buf(
    formatter: number,
    buffer: number,
    bufferLength: number,
    outWritten: number,
  ): number
  ghostty_snapshot_encode_alloc(
    terminal: number,
    allocator: number,
    outPointer: number,
    outLength: number,
  ): number
  ghostty_snapshot_decoder_new_buf(
    allocator: number,
    outDecoder: number,
    data: number,
    length: number,
  ): number
  ghostty_snapshot_decoder_set(decoder: number, option: number, value: number): number
  ghostty_snapshot_decoder_decode(decoder: number, outTerminal: number): number
  ghostty_snapshot_decoder_free(decoder: number): void
  ghostty_terminal_selection_ordered(
    terminal: number,
    selection: number,
    desiredOrder: number,
    outSelection: number,
  ): number
  ghostty_terminal_selection_equal(
    terminal: number,
    firstSelection: number,
    secondSelection: number,
    outEqual: number,
  ): number
  ghostty_grid_ref_hyperlink_uri(
    ref: number,
    buffer: number,
    bufferLength: number,
    outLength: number,
  ): number
  ghostty_key_event_new(allocator: number, outEvent: number): number
  ghostty_key_event_free(event: number): void
  ghostty_key_event_set_action(event: number, action: number): number
  ghostty_key_event_set_key(event: number, key: number): number
  ghostty_key_event_set_mods(event: number, modifiers: number): number
  ghostty_key_event_set_consumed_mods(event: number, modifiers: number): number
  ghostty_key_event_set_composing(event: number, composing: number): number
  ghostty_key_event_set_utf8(event: number, utf8: number): number
  ghostty_key_event_set_unshifted_codepoint(event: number, codepoint: number): number
  ghostty_key_encoder_new(allocator: number, outEncoder: number): number
  ghostty_key_encoder_free(encoder: number): void
  ghostty_key_encoder_set(encoder: number, option: number, value: number): number
  ghostty_key_encoder_set_from_terminal(encoder: number, terminal: number): number
  ghostty_key_encoder_encode(
    encoder: number,
    event: number,
    buffer: number,
    bufferLength: number,
    outLength: number,
  ): number
  ghostty_mouse_event_new(allocator: number, outEvent: number): number
  ghostty_mouse_event_free(event: number): void
  ghostty_mouse_event_set_action(event: number, action: number): number
  ghostty_mouse_event_set_button(event: number, button: number): number
  ghostty_mouse_event_clear_button(event: number): number
  ghostty_mouse_event_set_mods(event: number, modifiers: number): number
  ghostty_mouse_event_set_position(event: number, position: number): number
  ghostty_mouse_encoder_new(allocator: number, outEncoder: number): number
  ghostty_mouse_encoder_free(encoder: number): void
  ghostty_mouse_encoder_set(encoder: number, option: number, value: number): number
  ghostty_mouse_encoder_set_from_terminal(encoder: number, terminal: number): number
  ghostty_mouse_encoder_reset(encoder: number): number
  ghostty_mouse_encoder_encode(
    encoder: number,
    event: number,
    buffer: number,
    bufferLength: number,
    outLength: number,
  ): number
  ghostty_paste_is_safe(data: number, length: number): number
  ghostty_paste_encode(
    data: number,
    dataLength: number,
    bracketed: number,
    buffer: number,
    bufferLength: number,
    outWritten: number,
  ): number
  ghostty_focus_encode(
    event: number,
    buffer: number,
    bufferLength: number,
    outWritten: number,
  ): number
  ghostty_selection_gesture_event_new(allocator: number, outEvent: number, type: number): number
  ghostty_selection_gesture_event_free(event: number): void
  ghostty_selection_gesture_event_set(event: number, option: number, value: number): number
  ghostty_selection_gesture_new(allocator: number, outGesture: number): number
  ghostty_selection_gesture_free(gesture: number, terminal: number): void
  ghostty_selection_gesture_reset(gesture: number, terminal: number): void
  ghostty_selection_gesture_event(
    gesture: number,
    terminal: number,
    event: number,
    outSelection: number,
  ): number
  ghostty_selection_gesture_get(
    gesture: number,
    terminal: number,
    data: number,
    outValue: number,
  ): number
  ghostty_selection_gesture_get_multi(
    gesture: number,
    terminal: number,
    count: number,
    keys: number,
    values: number,
    outWritten: number,
  ): number
  ghostty_render_state_new(allocator: number, outState: number): number
  ghostty_render_state_free(state: number): void
  ghostty_render_state_clean(state: number): number
  ghostty_render_state_update(state: number, terminal: number): number
  ghostty_render_state_get(state: number, data: number, out: number): number
  ghostty_render_state_get_multi(
    state: number,
    count: number,
    keys: number,
    values: number,
    outWritten: number,
  ): number
  ghostty_render_state_set(state: number, option: number, value: number): number
  ghostty_render_state_row_iterator_new(allocator: number, outIterator: number): number
  ghostty_render_state_row_iterator_free(iterator: number): void
  ghostty_render_state_row_iterator_next(iterator: number): number
  ghostty_render_state_row_get(iterator: number, data: number, out: number): number
  ghostty_render_state_row_set(iterator: number, option: number, value: number): number
  ghostty_render_state_row_cells_new(allocator: number, outCells: number): number
  ghostty_render_state_row_cells_free(cells: number): void
  ghostty_render_state_row_cells_next(cells: number): number
  ghostty_render_state_row_cells_get(cells: number, data: number, out: number): number
  ghostty_sys_set(option: number, value: number): number
}

export interface BridgeFunctions {
  bridge_abort_sequence(terminal: number): void
  bridge_pwd_suffix_is_empty(
    terminal: number,
    columns: number,
    rows: number,
    startX: number,
    startY: number,
  ): number
  bridge_acknowledge(state: number, iterator: number, count: number): number
  bridge_read_rows(
    state: number,
    iterator: number,
    cells: number,
    mask: number,
    maskLength: number,
    dirtyOnly: number,
    snapshot: number,
  ): number
  bridge_read_text_rows(
    state: number,
    iterator: number,
    cells: number,
    mask: number,
    maskLength: number,
    dirtyOnly: number,
    snapshot: number,
  ): number
  bridge_read_retained_revisions(frame: number, out: number): void
  bridge_create_retained_frame(columns: number, rows: number): number
  bridge_destroy_retained_frame(handle: number): void
  bridge_capture_retained_frame(
    handle: number,
    baseline: number,
    full: number,
    state: number,
    iterator: number,
    cells: number,
    tagShift: number,
    styleShift: number,
    styleWidth: number,
    trackText: number,
  ): number
  bridge_read_retained_text(
    state: number,
    iterator: number,
    cells: number,
    mask: number,
    maskLength: number,
    dirtyOnly: number,
    snapshot: number,
  ): number
  bridge_read_retained_rows(
    state: number,
    iterator: number,
    cells: number,
    mask: number,
    maskLength: number,
    dirtyOnly: number,
    snapshot: number,
  ): number
  bridge_build_frame(
    state: number,
    iterator: number,
    cells: number,
    mask: number,
    maskLength: number,
    dirtyOnly: number,
    frame: number,
  ): number
  bridge_build_bidi_frame(
    state: number,
    iterator: number,
    cells: number,
    frame: number,
    projection: number,
  ): number
  bridge_destroy_frame_cache(cache: number): void
  bridge_create_glyph_index(): number
  bridge_destroy_glyph_index(index: number): void
  bridge_register_glyph(key: number, entry: number): void
  bridge_clear_glyphs(index: number): void
  bridge_invalidate_glyph_page(index: number, kind: number, layer: number, generation: number): void
  bridge_retry_deferred_glyphs(index: number): number
  /** 0 needs a rebuild, 1 patched the frame, and 2 needs a full upload. */
  bridge_patch_frame(frame: number): number
}

interface AbiField {
  offset: number
  size: number
  type: string
}

interface AbiTypeDescriptor {
  align: number
  kind: string
  size: number
}

export interface AbiLayout extends AbiTypeDescriptor {
  fields: Record<string, AbiField>
  kind: 'struct' | 'union'
}

export type AbiLayouts = Record<string, AbiTypeDescriptor>

/** Schema version of `ghostty_type_json` this binding layer understands. */
export const ABI_SCHEMA_VERSION = 1

interface AbiTarget {
  endian: string
  environment: string
  max_alignment: number
  os: string
  pointer_size: number
  target: string
  usize_size: number
}

export interface AbiManifest {
  abi: AbiTarget
  schema: number
  types: AbiLayouts
}
