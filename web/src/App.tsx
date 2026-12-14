import { useEffect, useState } from "react";
import { Navigate, Route, Routes, matchPath, useLocation, useNavigate } from "react-router-dom";
import { Sidebar } from "./components/Sidebar";
import { StartPage } from "./routes/StartPage";
import { BotStartPage } from "./routes/BotStartPage";
import { ChatPage } from "./routes/ChatPage";
import { setStartMessage } from "./startMessage";
import type { Attachment } from "../../worker/src/attachments";
import { createChat, deleteChat, getMe, listBots, listChats, listModels, removeChatMember, type Bot, type Chat, type Me, type Model } from "./api";

// The bot picked last time, so a reload lands where you were.
const BOT_KEY = "lechuga.bot";
function readBotKey(): string | null {
  try {
    return localStorage.getItem(BOT_KEY);
  } catch {
    return null;
  }
}

type Props = {
  me: Me;
  onSignOut: () => Promise<void>;
};

// The signed-in app: the sidebar around two routes, "/" (a fresh chat) and
// /c/<id>. Root only renders this with a session and a username.
export default function App({ me, onSignOut }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const [chats, setChats] = useState<Chat[]>([]);
  // My bots, Seed first, and the one the sidebar and the start page are on.
  const [bots, setBots] = useState<Bot[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(readBotKey);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [models, setModels] = useState<Model[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [balance, setBalance] = useState(me.balance);

  const activeChatId = matchPath("/c/:id", location.pathname)?.params.id ?? null;
  // A bot's own start page, /b/:botId: an empty chat with it.
  const startBotId = matchPath("/b/:botId", location.pathname)?.params.botId ?? null;
  // Only "/" keeps the landing look (photo, wordmark, one box), for arriving.
  // Everything else, a chat or a bot's start page, is chat mode.
  const landing = activeChatId === null && startBotId === null;

  useEffect(() => {
    listChats().then(setChats).catch(() => setChats([]));
    listBots().then(setBots).catch(() => setBots([]));
    listModels()
      .then((m) => {
        setModels(m);
        if (m.length > 0) setSelectedModel(m[0].id);
      })
      .catch(() => setModels([]));
  }, []);

  // A chat someone else shares with me should turn up without a reload, and
  // the balance has to follow the same way: in a shared chat anyone can spend
  // the owner's credits, and otherwise the owner's own window would sit on a
  // stale number while the money went.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden) return;
      void refreshChats();
      refreshBalance();
    }, 30000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keeps a locally shown placeholder title until the server has generated one.
  async function refreshChats() {
    let fresh: Chat[];
    try {
      fresh = await listChats();
    } catch {
      return;
    }
    setChats((prev) =>
      fresh
        .map((c) => (c.title ? c : { ...c, title: prev.find((p) => p.id === c.id)?.title ?? null }))
        .sort((a, b) => b.updated_at - a.updated_at)
    );
  }

  // The selected bot, falling back to Seed when the remembered one is gone.
  // On a bot's start page, that bot.
  const selectedBot = bots.find((b) => b.id === (startBotId ?? selectedBotId)) ?? bots[0] ?? null;

  function rememberBot(id: string) {
    setSelectedBotId(id);
    try {
      localStorage.setItem(BOT_KEY, id);
    } catch {
      // fine without
    }
  }

  // New chat with a bot: its start page, on its own model if it has one.
  // The drawer, where there is one, stays as it was: it closes when you
  // close it.
  function selectBot(id: string) {
    rememberBot(id);
    const bot = bots.find((b) => b.id === id);
    if (bot?.model && models.some((m) => m.id === bot.model)) setSelectedModel(bot.model);
    navigate(`/b/${id}`);
  }

  // A bot just made, and again as its draft and settings arrive: into the
  // list, or over the copy already there.
  function handleBotCreated(bot: Bot) {
    setBots((prev) => (prev.some((b) => b.id === bot.id) ? prev.map((b) => (b.id === bot.id ? { ...b, ...bot } : b)) : [...prev, bot]));
  }

  function refreshBalance() {
    getMe()
      .then((m) => setBalance(m.balance))
      .catch(() => {});
  }

  function selectChat(id: string) {
    setDrawerOpen(false);
    // The sidebar follows the chat to its bot, so New chat and the list
    // are the same bot's. A chat shared with me is with someone else's bot.
    const chat = chats.find((c) => c.id === id);
    if (chat && chat.user_id === me.id && chat.bot_id && chat.bot_id !== selectedBot?.id) rememberBot(chat.bot_id);
    navigate(`/c/${id}`);
  }

  // From the sidebar, the New chat button or a bot's dots: the start page,
  // with that bot. On a phone the drawer closes so the box to type in is
  // right there; on a wide screen the sidebar is docked and this is a no-op.
  function handleNewChat(botId: string) {
    setDrawerOpen(false);
    selectBot(botId);
  }

  // The ✕ beside a chat. On my own chat it deletes it, for everyone in it; on
  // one shared with me it only takes me out.
  async function handleDelete(id: string) {
    const target = chats.find((c) => c.id === id);
    // Mine to delete: I started it, or it's with a bot I own.
    const mine = !target || target.user_id === me.id || bots.some((b) => b.id === target.bot_id && b.role === "owner");
    if (mine && target?.people && !window.confirm("Delete this chat? It's shared, and it will be gone for everyone in it.")) return;
    if (!mine && !window.confirm("Leave this chat? It will disappear from your list. What you wrote stays in it.")) return;
    try {
      await (mine ? deleteChat(id) : removeChatMember(id, me.id));
    } catch {
      // list refresh below shows the real state
    }
    if (id === activeChatId) navigate("/");
    await refreshChats();
  }

  // A brand new chat shows a placeholder title in the sidebar until the
  // server generates one, so poll for it a few times.
  function handleFirstMessage(chatId: string, firstMessage: string) {
    const placeholder = firstMessage.length > 48 ? firstMessage.slice(0, 47) + "…" : firstMessage;
    const now = Date.now();
    setChats((prev) =>
      prev
        .map((c) => (c.id === chatId ? { ...c, updated_at: now, title: c.title ?? placeholder } : c))
        .sort((a, b) => b.updated_at - a.updated_at)
    );
    for (const ms of [4000, 10000, 20000]) setTimeout(() => void refreshChats(), ms);
  }

  // The start composer: create the chat, hand its first message to the chat
  // page, and move to /c/:id where the reply streams in.
  async function handleStartSend(content: string, model?: string, attachments: Attachment[] = []) {
    const { id } = await createChat(model || selectedModel, startBotId ?? selectedBot?.id);
    await refreshChats();
    setStartMessage(id, content, attachments);
    navigate(`/c/${id}`);
  }

  return (
    <div className={`app ${landing ? "landing" : "chat-mode"}`}>
      <button
        className={`sidebar-drawer-toggle ${drawerOpen ? "open" : ""}`}
        onClick={() => setDrawerOpen((v) => !v)}
        aria-label={drawerOpen ? "Close chats" : "Chats"}
      >
        {drawerOpen ? "✕" : "☰"}
      </button>
      {drawerOpen && <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />}
      <Sidebar
        chats={chats}
        bots={bots}
        onBotCreated={handleBotCreated}
        onBotStart={(bot) => selectBot(bot.id)}
        onBotPeople={(botId, people) => setBots((prev) => prev.map((b) => (b.id === botId ? { ...b, people } : b)))}
        onBotUpdated={handleBotCreated}
        onChatsChanged={refreshChats}
        activeChatId={activeChatId}
        open={drawerOpen}
        onSelect={selectChat}
        onNewChat={handleNewChat}
        selectedBotId={selectedBot?.id ?? null}
        onDelete={handleDelete}
        me={me}
        balance={balance}
        onSignOut={onSignOut}
      />
      <Routes>
        <Route
          path="/"
          element={
            <StartPage
              models={models}
              botName={selectedBot?.name ?? "Seed"}
              selectedModel={selectedModel}
              onSelectModel={setSelectedModel}
              onSend={handleStartSend}
              refreshChats={refreshChats}
            />
          }
        />
        <Route
          path="/b/:botId"
          element={<BotStartPage botId={startBotId ?? ""} bot={selectedBot} models={models} selectedModel={selectedModel} onSelectModel={setSelectedModel} onSend={handleStartSend} />}
        />
        <Route
          path="/c/:id"
          element={
            <ChatPage
              me={me}
              models={models}
              expectedModel={selectedModel}
              expectedBotName={selectedBot?.name ?? "Seed"}
              onFirstMessage={handleFirstMessage}
              refreshChats={refreshChats}
              refreshBalance={refreshBalance}
            />
          }
        />
        {/* Old invite links and anything unknown. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
