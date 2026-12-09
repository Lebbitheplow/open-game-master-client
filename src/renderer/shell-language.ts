// The shell opens before the game bundle. It can read the same saved
// preference for its first paint; all writes go through the game's locale
// writer, keeping the in-game Settings, catalog and request headers in sync.
export const APP_LANGUAGES = [
  ["auto", "Automatic"],
  ["en", "English"],
  ["fr", "Français"],
  ["es", "Español"],
  ["de", "Deutsch"],
  ["zh", "简体中文"],
] as const;
export type AppLanguageChoice = (typeof APP_LANGUAGES)[number][0];
type AppLanguage = Exclude<AppLanguageChoice, "auto">;

export function isAppLanguageChoice(value: unknown): value is AppLanguageChoice {
  return APP_LANGUAGES.some(([key]) => value === key);
}

export function readAppLanguageChoice(storage?: Pick<Storage, "getItem">): AppLanguageChoice {
  try {
    const value = (storage ?? window.localStorage).getItem("odm.locale");
    return isAppLanguageChoice(value) ? value : "auto";
  } catch {
    return "auto";
  }
}

// The shell does not yet have a full catalog. Cover the navigation and the
// first-run AI choices the quick switch is intended to make discoverable.
// Where the server's catalogs (src/lib/i18n there) carry the same English,
// these read as they do, so a word does not change on entering a world
// (tests/shell-language.test.mjs holds them together); the rest keep the
// catalogs' register: du, tu and tú.
export const SHELL_LABELS: Record<string, readonly [de: string, fr?: string, es?: string]> = {
  "Language": ["Sprache", "Langue", "Idioma"],
  "Automatic": ["Automatisch", "Automatique", "Automático"],
  "Menu": ["Menü", "Menu", "Menú"],
  "Back home": ["Zur Startseite", "Retour à l’accueil", "Volver al inicio"],
  "Home": ["Startseite", "Accueil", "Inicio"],
  "Settings": ["Einstellungen", "Paramètres", "Ajustes"],
  "Admin panel": ["Admin-Bereich", "Panneau d’administration", "Panel de administración"],
  "Close settings": ["Einstellungen schließen", "Fermer les paramètres", "Cerrar ajustes"],
  "User guide": ["Benutzerhandbuch", "Guide d’utilisation", "Guía de usuario"],
  "Close the guide": ["Handbuch schließen", "Fermer le guide", "Cerrar la guía"],
  "Quick start": ["Schnellstart", "Démarrage rapide", "Inicio rápido"],
  "New campaign": ["Neue Kampagne", "Nouvelle campagne", "Nueva campaña"],
  "Characters": ["Charaktere", "Personnages", "Personajes"],
  "Workshop": ["Werkstatt", "Atelier", "Taller"],
  "Rulebook": ["Regelbuch", "Livre de règles", "Reglamento"],
  "Join with a code": ["Mit Code beitreten", "Rejoindre avec un code", "Unirse con un código"],
  "Add a server": ["Server hinzufügen", "Ajouter un serveur", "Añadir un servidor"],
  "Your first tale": ["Deine erste Geschichte", "Ton premier conte", "Tu primer relato"],
  "Begin your world": ["Erschaffe deine Welt", "Crée ton monde", "Crea tu mundo"],
  "Start playing": ["Losspielen", "Commencer à jouer", "Empezar a jugar"],
  "Story AI": ["Erzähler-KI", "IA de l’histoire", "IA de la historia"],
  "Story AI for this device's world": ["Erzähler-KI für die Welt auf diesem Gerät", "IA de l’histoire pour le monde de cet appareil", "IA de la historia para el mundo de este dispositivo"],
  "No AI": ["Keine KI", "Sans IA", "Sin IA"],
  "Your OpenAI API key": ["Dein OpenAI-API-Schlüssel", "Ta clé d’API OpenAI", "Tu clave de API de OpenAI"],
  "An agent you already have": ["Einen vorhandenen Agenten nutzen", "Utiliser un agent déjà installé", "Usar un agente que ya tienes"],
  "Local AI on this machine": ["Lokale KI auf diesem Rechner", "IA locale sur cette machine", "IA local en esta máquina"],
  "Pick your storyteller": ["Wähle deinen Erzähler", "Choisis ton narrateur", "Elige tu narrador"],
  "Could not change the app language.": ["Die App-Sprache konnte nicht geändert werden.", "Impossible de changer la langue de l’application.", "No se pudo cambiar el idioma de la aplicación."],
  // The entry screens and Story AI setup, in German so far (a German
  // speaker's own wording). A language a line does not carry yet reads
  // English: its word is added to the line, in the order above.
  "No server needed. Your world lives on this computer, and friends can join from anywhere once you invite them.": ["Du brauchst keinen eigenen Server. Deine Welt läuft auf diesem Computer. Mit einer Einladung können Freunde von überall beitreten."],
  "No server needed. Your world lives on this device, and friends can join from anywhere once you invite them.": ["Du brauchst keinen eigenen Server. Deine Welt läuft auf diesem Gerät. Mit einer Einladung können Freunde von überall beitreten."],
  "This computer": ["Dieser Computer"],
  "This device": ["Dieses Gerät"],
  "Your world on this computer": ["Deine Welt auf diesem Computer"],
  "Your world on this device": ["Deine Welt auf diesem Gerät"],
  "Offline world ready.": ["Deine lokale Welt ist bereit."],
  "The road is dark": ["Das Abenteuer muss warten"],
  "The offline world could not start.": ["Die lokale Welt konnte nicht gestartet werden."],
  "Every campaign starts with an empty table.": ["Jede Kampagne beginnt mit einem leeren Tisch."],
  "Create one and invite your friends, or join theirs with a room code below.": ["Erstelle eine Kampagne und lade Freunde ein. Oder gib unten einen Raumcode ein, um ihnen beizutreten."],
  "A prepared one-evening adventure, heroes included": ["Ein fertiges Abenteuer für einen Abend, mit spielbereiten Helden."],
  "Your own table: its world, its rules, your friends": ["Dein eigener Spieltisch: deine Welt, deine Regeln, deine Freunde"],
  "Sit at a friend's table with their invite": ["Tritt mit einer Einladung dem Spieltisch eines Freundes bei."],
  "Forge a new world": ["Erschaffe eine neue Welt"],
  "Hide offline": ["Offline-Spieltische ausblenden"],
  "Your table": ["Dein Spieltisch"],
  "Your tables": ["Deine Spieltische"],
  "Refresh": ["Aktualisieren"],
  "No tables yet.": ["Noch keine Spieltische."],
  "Join by sigil": ["Mit Raumcode beitreten"],
  "Join with a room code": ["Mit Raumcode beitreten"],
  "Room code": ["Raumcode"],
  "Join": ["Beitreten"],
  "Enter a friend's room code. An invite link or a server address works too.": ["Gib den Raumcode, einen Einladungslink oder die Serveradresse ein."],
  "Where does your party gather?": ["Wo trifft sich deine Gruppe?"],
  "Room code, server address or invite link": ["Raumcode, Serveradresse oder Einladungslink"],
  "ABCD2345 or play.example.com": ["ABCD2345 oder play.example.com"],
  "Continue": ["Weiter"],
  "A room code from a friend, an invite link, or a QR link all work here.": ["Hier kannst du einen Raumcode, einen Einladungslink oder den Link eines QR-Codes eingeben."],
  "Scan a QR code": ["QR-Code scannen"],
  "Your world has not begun": ["Deine Welt ist noch nicht gestartet"],
  "Your world is asleep": ["Deine Welt ist nicht gestartet"],
  "Waking your world": ["Deine Welt wird gestartet"],
  "Your world could not start": ["Deine Welt konnte nicht gestartet werden"],
  "Your world is awake": ["Deine Welt läuft"],
  "Your world is awake · server {version}": ["Deine Welt läuft · Server {version}"],
  "No world on this device · play on a server": ["Keine lokale Welt verfügbar · spiele auf einem Server"],
  "Looking for your tables...": ["Deine Spieltische werden gesucht …"],
  "Add a server or begin your world, and your tables gather here.": ["Hier erscheinen deine Spieltische, sobald du einen Server hinzufügst oder deine Welt startest."],
  "Every remote host is offline right now. Turn off Hide offline to see them.": ["Alle anderen Server sind gerade offline. Deaktiviere „Offline-Spieltische ausblenden“, um sie zu sehen."],
  "Check for updates": ["Nach Updates suchen"],
  "Privacy policy": ["Datenschutzerklärung"],
  "Terms of service": ["Nutzungsbedingungen"],
  "Ctrl+M brings you back here from any world.": ["Mit Strg+M kommst du aus jeder Welt hierher zurück."],
  "Name your adventurer": ["Wie heißt dein Abenteurer?"],
  "The name friends see at the table. Letters, digits, _ and - only.": ["Diesen Namen sehen deine Freunde am Spieltisch. Erlaubt sind nur Buchstaben, Ziffern, Unterstriche und Bindestriche."],
  "Your name": ["Dein Name"],
  "How the table will know you": ["So nennt dich die Gruppe"],
  "For every campaign in this world. Who runs each table (the AI, you, or a friend) is chosen when that campaign is made.": ["Diese Einstellung gilt für die ganze Welt. Ob die KI, du oder ein Freund den Spieltisch leitet, legst du beim Erstellen der Kampagne fest."],
  "Your world plays with": ["In dieser Welt eingerichtet"],
  "A person runs every table; no AI tells the story.": ["Alle Spieltische werden von Menschen geleitet. Die KI erzählt nicht."],
  "Painted placeholders until something can paint.": ["Ohne Bilddienst werden Platzhalter angezeigt."],
  "Read aloud when a speech engine is found here.": ["Die Geschichte wird vorgelesen, sobald ein Sprachdienst verfügbar ist."],
  "A person runs every table, and the app keeps the sheets, dice and maps.": ["Ein Mensch leitet den Spieltisch. Die App verwaltet Charakterbögen, Würfel und Karten."],
  "One key tells the story, paints the pictures and can read it aloud, billed to it. No GPU needed.": ["Mit einem API-Schlüssel kannst du erzählen, Bilder erzeugen und vorlesen lassen. Die Nutzung wird darüber abgerechnet. Du brauchst keine Grafikkarte."],
  "Claude Code, Codex, opencode, Grok Build, Pi or the Antigravity CLI tells the story on its own sign-in, with none of its own tools.": ["Claude Code, Codex, opencode, Grok Build, Pi oder die Antigravity CLI erzählen über ihr eigenes Konto und ohne Zugriff auf ihre Werkzeuge."],
  "Free and private: a guided install sized to your hardware. Needs at least {min} GB of graphics memory.": ["Kostenlos und lokal: Die App richtet ein Modell passend zu deiner Hardware ein. Du brauchst mindestens {min} GB Grafikspeicher."],
  "{model} is installed on this computer: free and private.": ["{model} ist auf diesem Computer installiert. Es läuft lokal und kostenlos."],
  "Free and private: this computer runs {model}, a {size} GB download the app sets up for you.": ["Kostenlos und lokal: Die App richtet {model} auf diesem Computer ein. Downloadgröße: {size} GB."],
  "fits this computer": ["Für diesen Computer geeignet"],
  "installed": ["Installiert"],
  "this computer": ["dieser Computer"],
  "{size} GB of unified memory": ["{size} GB gemeinsamen Speicher"],
  "{size} GB of graphics memory": ["{size} GB Grafikspeicher"],
  "Needs at least {min} GB of graphics memory, and {gpu} has {memory}. Your OpenAI key, an agent or a person tells the story here instead.": ["Du brauchst mindestens {min} GB Grafikspeicher. Verfügbar: {memory} ({gpu}). Alternativ kannst du OpenAI, einen vorhandenen Agenten oder eine menschliche Spielleitung nutzen."],
  "Checking this world's speech-to-text...": ["Spracheingabe wird geprüft …"],
  "Speech to text": ["Spracheingabe"],
  "Install speech to text": ["Spracheingabe installieren"],
  "Try again": ["Erneut versuchen"],
  "Not installed. Speak summaries and notes instead of typing them: a {size} MB download, runs on this computer.": ["Nicht installiert. Diktiere Zusammenfassungen und Notizen statt sie zu tippen. Der Download ist {size} MB groß und die Erkennung läuft lokal."],
  "Downloading Whisper: {progress}%.": ["Whisper wird heruntergeladen: {progress} %."],
  "Installed. Dictation in your world writes down what you say, on this computer.": ["Installiert. Die Spracheingabe wandelt deine Worte lokal in Text um."],
  "A Whisper service on this computer already writes down what you say.": ["Ein Whisper-Dienst auf diesem Computer wandelt deine Worte bereits in Text um."],
  "Dictation goes to OpenAI on your key. Install this ({size} MB) to keep it free and on this computer.": ["Die Spracheingabe läuft über deinen OpenAI-Schlüssel. Installiere dieses Modell ({size} MB), damit sie kostenlos und lokal läuft."],
  "The download failed: {error}.": ["Der Download ist fehlgeschlagen: {error}."],
  "no reason given": ["kein Grund angegeben"],
  "Connect your OpenAI API key": ["OpenAI-API-Schlüssel hinterlegen"],
  "The key is stored by your local server and never shared with players.": ["Dein lokaler Server speichert den Schlüssel. Andere Spieler sehen ihn nicht."],
  "API key": ["API-Schlüssel"],
  "Game Master model": ["Modell für die Spielleitung"],
  "Saved on this device. Blank keeps it.": ["Auf diesem Gerät gespeichert. Lass das Feld leer, um den Schlüssel zu behalten."],
  "One of the models your key lists": ["Eines der verfügbaren Modelle"],
  "Utility model (cheaper, for summaries)": ["Hilfsmodell (günstiger, etwa für Zusammenfassungen)"],
  "Blank uses the Game Master model": ["Leer lassen, um das Modell für die Spielleitung zu nutzen"],
  "Enter the key to see the models it can use.": ["Gib den Schlüssel ein, um die verfügbaren Modelle anzuzeigen."],
  "Listing the models your key can use…": ["Verfügbare Modelle werden geladen …"],
  "Your key's models could not be listed.": ["Die verfügbaren Modelle konnten nicht geladen werden."],
  "Your key lists no models that can tell the story.": ["Für diesen Schlüssel sind keine geeigneten Erzählmodelle verfügbar."],
  "Your key lists {count} models that can tell the story. Pick one, or type another it serves.": ["Für diesen Schlüssel sind {count} Erzählmodelle verfügbar. Wähle eines aus oder gib ein anderes verfügbares Modell ein."],
  "Save and play": ["Speichern und losspielen"],
  "One key for this whole device: every campaign here uses it, new or old, for the story and for pictures.": ["Dieser Schlüssel gilt auf dem gesamten Gerät. Neue und bestehende Kampagnen nutzen ihn für Erzählung und Bilder."],
  "Read the story aloud with OpenAI's voices too (suggested; billed per passage)": ["Die Geschichte auch mit OpenAI-Stimmen vorlesen lassen (empfohlen; Abrechnung pro Textabschnitt)"],
  "Optional tuning: helper model and speed": ["Optional: Hilfsmodell und Geschwindigkeit einstellen"],
  "Choose the Game Master model from the ones your key lists.": ["Wähle eines der verfügbaren Modelle für die Spielleitung."],
  "Fast processing (premium price)": ["Schnellere Verarbeitung (Aufpreis)"],
  "Fast processing": ["Schnellere Verarbeitung"],
  "Fast processing for the Game Master (premium price)": ["Schnellere Verarbeitung für die Spielleitung (Aufpreis)"],
  "Fast processing for the utility model (premium price)": ["Schnellere Verarbeitung für das Hilfsmodell (Aufpreis)"],
  "Fast answers sooner for about twice the price per token (2x to 2.5x of a Codex or Claude plan's usage, paid from usage credits on Claude). It applies to every campaign this setting serves.": ["Der Schnellmodus antwortet früher und kostet pro Token etwa doppelt so viel. Bei Codex oder Claude verbraucht er etwa das 2- bis 2,5-Fache des Kontingents; Claude rechnet zusätzliche Nutzung über Guthaben ab. Die Einstellung gilt für alle Kampagnen, die dieses Modell verwenden."],
  "On": ["An"],
  "Off": ["Aus"],
  "Use an agent you already have": ["Vorhandenen Agenten nutzen"],
  "Claude Code, Codex, opencode, Grok Build or Pi tells the story on its own sign-in. It gets none of its own tools: only the table's rules, turn by turn, the same as the built-in storyteller.": ["Claude Code, Codex, opencode, Grok Build oder Pi erzählen über ihr eigenes Konto. Genau wie der eingebaute Erzähler erhalten sie Zug für Zug nur die Spielregeln, ohne Zugriff auf ihre Werkzeuge."],
  "Add it anyway": ["Trotzdem hinzufügen"],
  "Check again": ["Erneut prüfen"],
  "Agent program": ["Agentenprogramm"],
  "Agents": ["Agenten"],
  "not installed": ["Nicht installiert"],
  "not available here": ["Hier nicht verfügbar"],
  "sign in needed": ["Anmeldung erforderlich"],
  "needs attention": ["Einrichtung prüfen"],
  "ready": ["Bereit"],
  "Looking for your agents": ["Agenten werden gesucht"],
  "Checking which agent programs this computer has...": ["Die App sucht nach installierten Agentenprogrammen …"],
  "Not chosen yet.": ["Noch nicht ausgewählt."],
  "ComfyUI on this computer paints the pictures.": ["ComfyUI erzeugt die Bilder lokal."],
  "OpenAI paints the pictures, on your key.": ["OpenAI erzeugt die Bilder über deinen API-Schlüssel."],
  "OpenAI's voices read the story aloud.": ["Stimmen von OpenAI lesen die Geschichte vor."],
  "Kokoro reads the story aloud.": ["Kokoro liest die Geschichte vor."],
  "The story is read on screen.": ["Die Geschichte erscheint nur als Text."],
  "{agent} was not found on this machine.": ["{agent} wurde auf diesem Computer nicht gefunden."],
  "{agent} was not found on this computer.": ["{agent} wurde auf diesem Computer nicht gefunden."],
  "{agents} cannot play the full rules, so it is left off the list.": ["{agents} unterstützt nicht alle Regeln und wird deshalb nicht angezeigt."],
  "{agents} cannot play the full rules, so they are left off the list.": ["Diese Agenten unterstützen nicht alle Regeln und werden deshalb nicht angezeigt: {agents}."],
  "Not available here.": ["Hier nicht verfügbar."],
  "{agent} is installed but not signed in. Sign it in once in a terminal, then check again.": ["{agent} ist installiert, aber nicht angemeldet. Melde dich einmal im Terminal an und prüfe es dann erneut."],
  "{agent} is not installed. Install it in a terminal, sign it in, then check again.": ["{agent} ist nicht installiert. Installiere es im Terminal, melde dich an und prüfe es dann erneut."],
  "Have {name} in a desktop app? That copy doesn't count: Open Game Master runs the command-line program, installed with this command. It signs in with the same account.": [
    "Du hast {name} in einer Desktop-App? Diese Kopie zählt nicht: Open Game Master führt das Kommandozeilenprogramm aus, das du mit diesem Befehl installierst. Es meldet sich mit demselben Konto an.",
    "Tu as {name} dans une application de bureau ? Cette copie ne compte pas : Open Game Master lance le programme en ligne de commande, installé avec cette commande. Il se connecte avec le même compte.",
    "¿Tienes {name} en una aplicación de escritorio? Esa copia no cuenta: Open Game Master ejecuta el programa de línea de comandos, que se instala con este comando. Inicia sesión con la misma cuenta.",
  ],
};

// The shell's words in Simplified Chinese (discussion #1307 on the server),
// beside SHELL_LABELS: that table holds German, French and Spanish by
// position, and every line here has its Chinese, so it is a table of its own.
// Where the server's zh.json carries the same English these read as it does,
// so a word does not change on entering a world (tests/shell-language.test.mjs).
// A machine translation nobody who reads Chinese has checked yet: corrections
// are welcome as pull requests.
export const SHELL_ZH: Readonly<Record<string, string>> = {
  "Language": "语言",
  "Automatic": "自动",
  "Menu": "菜单",
  "Back home": "返回首页",
  "Home": "首页",
  "Settings": "设置",
  "Admin panel": "管理面板",
  "Close settings": "关闭设置",
  "User guide": "使用指南",
  "Close the guide": "关闭指南",
  "Quick start": "快速开团",
  "New campaign": "新建战役",
  "Characters": "角色",
  "Workshop": "剧本工作坊",
  "Rulebook": "规则书",
  "Join with a code": "输入房间代码加入",
  "Add a server": "添加服务器",
  "Your first tale": "你的第一场冒险",
  "Begin your world": "创建你的世界",
  "Start playing": "开始游戏",
  "Story AI": "AI 主持人",
  "Story AI for this device's world": "本机世界的 AI 主持人",
  "No AI": "不使用 AI",
  "Your OpenAI API key": "你的 OpenAI API 密钥",
  "An agent you already have": "使用已配置的 AI 助手",
  "Local AI on this machine": "使用本机 AI",
  "Pick your storyteller": "选择故事主持人",
  "Could not change the app language.": "无法切换应用语言。",
  "No server needed. Your world lives on this computer, and friends can join from anywhere once you invite them.": "无需服务器。你的世界就在这台电脑上，邀请朋友后，他们在哪里都能加入。",
  "No server needed. Your world lives on this device, and friends can join from anywhere once you invite them.": "无需服务器。你的世界就在这台设备上，邀请朋友后，他们在哪里都能加入。",
  "This computer": "本机",
  "This device": "本设备",
  "Your world on this computer": "本机世界",
  "Your world on this device": "本设备上的世界",
  "Offline world ready.": "离线世界已就绪。",
  "The road is dark": "前路昏暗",
  "The offline world could not start.": "离线世界无法启动。",
  "Every campaign starts with an empty table.": "每场战役都从一张空桌开始。",
  "Create one and invite your friends, or join theirs with a room code below.": "创建跑团桌并邀请朋友，或在下方输入房间代码加入。",
  "A prepared one-evening adventure, heroes included": "内置一晚短冒险，附预设角色",
  "Your own table: its world, its rules, your friends": "创建自己的跑团桌，设置世界和规则，邀请朋友",
  "Sit at a friend's table with their invite": "凭邀请加入朋友的跑团桌",
  "Forge a new world": "创建新世界",
  "Hide offline": "隐藏离线桌",
  "Your table": "你的跑团桌",
  "Your tables": "你的跑团桌",
  "Refresh": "刷新",
  "No tables yet.": "还没有跑团桌。",
  "Join by sigil": "用印记加入",
  "Join with a room code": "用房间代码加入",
  "Room code": "房间代码",
  "Join": "加入",
  "Enter a friend's room code. An invite link or a server address works too.": "输入朋友的房间代码。邀请链接或服务器地址也可以。",
  "Where does your party gather?": "你的队伍在哪里集合？",
  "Room code, server address or invite link": "房间代码、服务器地址或邀请链接",
  "ABCD2345 or play.example.com": "ABCD2345 或 play.example.com",
  "Continue": "继续",
  "A room code from a friend, an invite link, or a QR link all work here.": "朋友给的房间代码、邀请链接或二维码链接都可以在这里使用。",
  "Scan a QR code": "扫描二维码",
  "Your world has not begun": "你的世界尚未开始",
  "Your world is asleep": "你的世界正在沉睡",
  "Waking your world": "正在唤醒你的世界",
  "Your world could not start": "你的世界无法启动",
  "Your world is awake": "你的世界已苏醒",
  "Your world is awake · server {version}": "你的世界已苏醒 · 服务器 {version}",
  "No world on this device · play on a server": "本设备上没有世界 · 在服务器上游玩",
  "Looking for your tables...": "正在寻找你的跑团桌…",
  "Add a server or begin your world, and your tables gather here.": "添加服务器或创建你的世界，你的跑团桌会汇集在这里。",
  "Every remote host is offline right now. Turn off Hide offline to see them.": "所有远程主机目前都离线。关闭“隐藏离线桌”即可看到它们。",
  "Check for updates": "检查更新",
  "Privacy policy": "隐私政策",
  "Terms of service": "服务条款",
  "Ctrl+M brings you back here from any world.": "在任何世界中按 Ctrl+M 都能回到这里。",
  "Name your adventurer": "为你的冒险者取名",
  "The name friends see at the table. Letters, digits, _ and - only.": "朋友在跑团桌上看到的名字。只能使用字母、数字、_ 和 -。",
  "Your name": "你的名字",
  "How the table will know you": "跑团桌上大家对你的称呼",
  "For every campaign in this world. Who runs each table (the AI, you, or a friend) is chosen when that campaign is made.": "适用于这个世界中的所有战役。每张跑团桌由谁主持（AI、你或朋友）在创建该战役时选择。",
  "Your world plays with": "你的世界使用",
  "A person runs every table; no AI tells the story.": "每张跑团桌都由真人主持，不用 AI 讲故事。",
  "Painted placeholders until something can paint.": "在能够绘图之前，使用绘制好的占位图。",
  "Read aloud when a speech engine is found here.": "在这里找到语音引擎后朗读。",
  "A person runs every table, and the app keeps the sheets, dice and maps.": "每张跑团桌由真人主持，应用负责管理角色卡、骰子和地图。",
  "One key tells the story, paints the pictures and can read it aloud, billed to it. No GPU needed.": "一个密钥即可讲故事、绘制图片并朗读，费用记在该密钥上。无需 GPU。",
  "Claude Code, Codex, opencode, Grok Build, Pi or the Antigravity CLI tells the story on its own sign-in, with none of its own tools.": "由 Claude Code、Codex、opencode、Grok Build、Pi 或 Antigravity CLI 用它自己的登录讲故事，不使用它自带的任何工具。",
  "Free and private: a guided install sized to your hardware. Needs at least {min} GB of graphics memory.": "免费且私密：按你的硬件引导安装。至少需要 {min} GB 显存。",
  "{model} is installed on this computer: free and private.": "{model} 已安装在这台电脑上：免费且私密。",
  "Free and private: this computer runs {model}, a {size} GB download the app sets up for you.": "免费且私密：这台电脑运行 {model}，应用会为你下载并设置（{size} GB）。",
  "fits this computer": "适合这台电脑",
  "installed": "已安装",
  "this computer": "本机",
  "{size} GB of unified memory": "{size} GB 统一内存",
  "{size} GB of graphics memory": "{size} GB 显存",
  "Needs at least {min} GB of graphics memory, and {gpu} has {memory}. Your OpenAI key, an agent or a person tells the story here instead.": "至少需要 {min} GB 显存，而 {gpu} 只有 {memory}。在这里可以改用你的 OpenAI 密钥、AI 助手或真人来讲故事。",
  "Checking this world's speech-to-text...": "正在检查这个世界的语音转文字…",
  "Speech to text": "语音转文字",
  "Install speech to text": "安装语音转文字",
  "Try again": "重试",
  "Not installed. Speak summaries and notes instead of typing them: a {size} MB download, runs on this computer.": "未安装。用说话代替打字来记录摘要和笔记：下载 {size} MB，在这台电脑上运行。",
  "Downloading Whisper: {progress}%.": "正在下载 Whisper：{progress}%。",
  "Installed. Dictation in your world writes down what you say, on this computer.": "已安装。你世界里的听写会在这台电脑上记下你说的话。",
  "A Whisper service on this computer already writes down what you say.": "这台电脑上已有 Whisper 服务在记录你说的话。",
  "Dictation goes to OpenAI on your key. Install this ({size} MB) to keep it free and on this computer.": "听写目前通过你的密钥发送给 OpenAI。安装此项（{size} MB）即可免费并在这台电脑上完成。",
  "The download failed: {error}.": "下载失败：{error}。",
  "no reason given": "未给出原因",
  "Connect your OpenAI API key": "连接你的 OpenAI API 密钥",
  "The key is stored by your local server and never shared with players.": "密钥保存在你的本地服务器上，绝不会分享给玩家。",
  "API key": "API 密钥",
  "Game Master model": "主持人模型",
  "Saved on this device. Blank keeps it.": "已保存在本设备上。留空则保持不变。",
  "One of the models your key lists": "你的密钥列出的模型之一",
  "Utility model (cheaper, for summaries)": "辅助模型（更便宜，用于摘要）",
  "Blank uses the Game Master model": "留空则使用主持人模型",
  "Enter the key to see the models it can use.": "输入密钥以查看它可用的模型。",
  "Listing the models your key can use…": "正在列出你的密钥可用的模型…",
  "Your key's models could not be listed.": "无法列出你的密钥的模型。",
  "Your key lists no models that can tell the story.": "你的密钥没有列出能讲故事的模型。",
  "Your key lists {count} models that can tell the story. Pick one, or type another it serves.": "你的密钥列出了 {count} 个能讲故事的模型。选择一个，或输入它支持的其他模型。",
  "Save and play": "保存并开始游戏",
  "One key for this whole device: every campaign here uses it, new or old, for the story and for pictures.": "整台设备共用一个密钥：这里的每个战役，无论新旧，都用它来讲故事和绘制图片。",
  "Read the story aloud with OpenAI's voices too (suggested; billed per passage)": "同时用 OpenAI 的语音朗读故事（推荐；按段落计费）",
  "Optional tuning: helper model and speed": "可选调整：辅助模型和速度",
  "Choose the Game Master model from the ones your key lists.": "从你的密钥列出的模型中选择主持人模型。",
  "Fast processing (premium price)": "快速处理（溢价）",
  "Fast processing": "快速处理",
  "Fast processing for the Game Master (premium price)": "主持人快速处理（溢价）",
  "Fast processing for the utility model (premium price)": "辅助模型快速处理（溢价）",
  "Fast answers sooner for about twice the price per token (2x to 2.5x of a Codex or Claude plan's usage, paid from usage credits on Claude). It applies to every campaign this setting serves.": "快速档响应更快，每个 token 的价格约为两倍（Codex 或 Claude 套餐用量的 2 到 2.5 倍，在 Claude 上从用量额度中支付）。它适用于此设置所服务的每个战役。",
  "On": "开",
  "Off": "关",
  "Use an agent you already have": "使用你已有的 AI 助手",
  "Claude Code, Codex, opencode, Grok Build or Pi tells the story on its own sign-in. It gets none of its own tools: only the table's rules, turn by turn, the same as the built-in storyteller.": "由 Claude Code、Codex、opencode、Grok Build 或 Pi 用它自己的登录讲故事。它不使用自带的任何工具：只按跑团桌的规则逐回合进行，与内置的讲述者相同。",
  "Add it anyway": "仍然添加",
  "Check again": "重新检查",
  "Agent program": "AI 助手",
  "Agents": "代理",
  "not installed": "未安装",
  "not available here": "此处不可用",
  "sign in needed": "需要登录",
  "needs attention": "需要处理",
  "ready": "已准备",
  "Looking for your agents": "正在寻找你的 AI 助手",
  "Checking which agent programs this computer has...": "正在检查这台电脑上有哪些 AI 助手程序…",
  "Not chosen yet.": "尚未选择。",
  "ComfyUI on this computer paints the pictures.": "由这台电脑上的 ComfyUI 绘制图片。",
  "OpenAI paints the pictures, on your key.": "由 OpenAI 用你的密钥绘制图片。",
  "OpenAI's voices read the story aloud.": "由 OpenAI 的语音朗读故事。",
  "Kokoro reads the story aloud.": "由 Kokoro 朗读故事。",
  "The story is read on screen.": "故事在屏幕上阅读。",
  "{agent} was not found on this machine.": "这台电脑上找不到 {agent}。",
  "{agent} was not found on this computer.": "这台电脑上找不到 {agent}。",
  "{agents} cannot play the full rules, so it is left off the list.": "{agents} 无法运行完整规则，因此未列入列表。",
  "{agents} cannot play the full rules, so they are left off the list.": "{agents} 无法运行完整规则，因此未列入列表。",
  "Not available here.": "此处不可用。",
  "{agent} is installed but not signed in. Sign it in once in a terminal, then check again.": "{agent} 已安装但未登录。请在终端中登录一次，然后重新检查。",
  "{agent} is not installed. Install it in a terminal, sign it in, then check again.": "{agent} 未安装。请在终端中安装并登录，然后重新检查。",
  "Have {name} in a desktop app? That copy doesn't count: Open Game Master runs the command-line program, installed with this command. It signs in with the same account.": "{name} 装在桌面应用里了？那份不算：Open Game Master 运行的是命令行程序，用此命令安装。它使用同一个账户登录。",
  "Continue your tale": "继续冒险",
  "Enter the world": "进入世界",
};

export function appLanguage(choice: AppLanguageChoice, tag: string): AppLanguage {
  if (choice !== "auto") return choice;
  const language = tag.split("-")[0]?.toLowerCase();
  return language === "fr" || language === "es" || language === "de" || language === "zh" ? language : "en";
}

export function shellText(key: string, language = appLanguage(readAppLanguageChoice(), document.documentElement.lang)): string {
  if (language === "zh") return Object.hasOwn(SHELL_ZH, key) ? (SHELL_ZH[key] ?? key) : key;
  const values = Object.hasOwn(SHELL_LABELS, key) ? SHELL_LABELS[key] : undefined;
  if (language === "en" || !values) return key;
  return values[language === "de" ? 0 : language === "fr" ? 1 : 2] ?? key;
}

function hasShellText(key: string): boolean {
  return Object.hasOwn(SHELL_LABELS, key) || Object.hasOwn(SHELL_ZH, key);
}

export function formatShellText(
  key: string, values: Readonly<Record<string, string | number>>,
  language = appLanguage(readAppLanguageChoice(), document.documentElement.lang),
): string {
  return shellText(key, language).replace(/\{(\w+)\}/g, (original, name: string) => {
    if (!Object.hasOwn(values, name)) return original;
    const value = values[name];
    return typeof value === "number" && language !== "en" ? new Intl.NumberFormat(language).format(value) : String(value);
  });
}

// These stay bound to the same node so a live language switch never rewrites
// an input value, checkbox, or progress state.
const computedText = new WeakMap<HTMLElement, () => string>();
export function localizeShellComputed<T extends HTMLElement>(node: T, render: () => string): T {
  delete node.dataset.shellText;
  computedText.set(node, render);
  node.dataset.shellComputed = "";
  node.textContent = render();
  return node;
}

export function localizeShellPlaceholder(node: HTMLInputElement, key: string): void {
  if (hasShellText(key)) node.dataset.shellPlaceholder = key;
  else delete node.dataset.shellPlaceholder;
  node.placeholder = shellText(key);
}

// Update only marked UI labels, not the whole wizard: an in-progress setup,
// player input, and input focus should survive a language change.
export function localizeShellText<T extends HTMLElement>(node: T, key: string): T {
  computedText.delete(node);
  delete node.dataset.shellComputed;
  if (hasShellText(key)) node.dataset.shellText = key;
  else delete node.dataset.shellText;
  node.textContent = shellText(key);
  return node;
}

export function localizeShellLabel<T extends HTMLElement>(node: T, key: string): T {
  if (hasShellText(key)) {
    node.dataset.shellLabel = key;
    const label = shellText(key);
    node.setAttribute("aria-label", label);
    node.title = label;
  }
  return node;
}

export function syncShellLanguage(root: ParentNode = document): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-shell-text]")) {
    localizeShellText(node, node.dataset.shellText ?? "");
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-shell-label]")) {
    localizeShellLabel(node, node.dataset.shellLabel ?? "");
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-shell-computed]")) {
    const render = computedText.get(node);
    if (render) node.textContent = render();
  }
  for (const node of root.querySelectorAll<HTMLInputElement>("[data-shell-placeholder]")) {
    localizeShellPlaceholder(node, node.dataset.shellPlaceholder ?? "");
  }
  const choice = readAppLanguageChoice();
  for (const select of root.querySelectorAll<HTMLSelectElement>(".app-language select")) {
    select.value = choice;
    const first = select.options[0];
    if (first) first.text = shellText("Automatic");
  }
  for (const badge of root.querySelectorAll<HTMLElement>(".app-language-code")) {
    badge.textContent = appLanguage(choice, document.documentElement.lang).toUpperCase();
  }
}
