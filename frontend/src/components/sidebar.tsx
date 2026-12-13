"use client";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useSession } from "./providers";
import { useTrack } from "./page";
import Link from "next/link";
import { Icon, Loading, Modal, useSidebarShortcut } from "./ui";
import { DeleteChatModal, RecentChats, type RecentChat } from "./recent-chats";
import { Collection } from "./collection";

// The recent chats sidebar, the same on every screen. On a wide screen it is a column beside
// the content and the choice to fold it is kept across screens and visits; on a narrow one it
// is a drawer that starts closed on every screen.
const KEY = "dopia:sidebar";

/** Follows `data-sidebar` on <html>, which `layout.tsx` sets before first paint. */
function subscribe(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-sidebar"],
  });
  return () => observer.disconnect();
}
const folded = () => document.documentElement.dataset.sidebar === "closed";

export type SidebarState = {
  /** Whether the list is on screen: the column on a wide screen, the drawer on a narrow one. */
  open: boolean;
  /** A change the visitor asked for: the menu button, the shortcut, or the drawer's close. */
  toggle: (open: boolean) => void;
  drawerOpen: boolean;
  /** Closes the drawer without counting it as the visitor's choice (a link was followed). */
  closeDrawer: () => void;
};

/** The sidebar's state for one screen, with Cmd/Ctrl+B bound to it. */
export function useSidebar(): SidebarState {
  const send = useTrack();
  const columnOpen = !useSyncExternalStore(subscribe, folded, () => false);
  const [mobile, setMobile] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 650px)");
    const update = () => {
      setMobile(media.matches);
      if (!media.matches) setDrawerOpen(false);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const open = mobile ? drawerOpen : columnOpen;
  function toggle(next: boolean) {
    send("sidebar_toggled", { open: next });
    if (mobile) {
      setDrawerOpen(next);
      return;
    }
    if (next) delete document.documentElement.dataset.sidebar;
    else document.documentElement.dataset.sidebar = "closed";
    try {
      if (next) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, "closed");
    } catch {
      // Storage may be blocked: the choice then lasts for this page only.
    }
  }
  useSidebarShortcut(() => toggle(!open));
  return {
    open,
    toggle,
    drawerOpen,
    closeDrawer: () => setDrawerOpen(false),
  };
}

export function Sidebar({
  state,
  currentId,
  onNavigate,
  onDeleted,
  drawerTitle,
  collection,
}: {
  state: SidebarState;
  /** The room on screen: shown in the list but not a link. */
  currentId?: string;
  onNavigate?: () => void;
  /** After a chat is deleted; the chat room uses it to leave a deleted room. */
  onDeleted?: (chat: RecentChat) => void | Promise<void>;
  /** Shown in place of the drawer's title, for a screen whose header has no logo. */
  drawerTitle?: ReactNode;
  /**
   * The chat room only: whether its character has pictures to collect, "loading" until the
   * room is read. With pictures the sidebar has two tabs and opens on the collection.
   */
  collection?: "loading" | "show" | "none";
}) {
  const { t } = useSession();
  const send = useTrack();
  const [deleteTarget, setDeleteTarget] = useState<RecentChat | null>(null);
  // Not kept: every room opens on the collection (the chat room keys this by room).
  const [tab, setTab] = useState<"collection" | "list">("collection");
  const tabs = collection === "show" && (
    <div className="sidebar_tabs" role="tablist">
      {(["collection", "list"] as const).map((name) => (
        <button
          key={name}
          type="button"
          role="tab"
          aria-selected={tab === name}
          onClick={() => setTab(name)}
        >
          {t(name === "collection" ? "chat.collection" : "common.recent")}
        </button>
      ))}
    </div>
  );
  const collecting = collection === "show" && tab === "collection";
  return (
    <>
      <aside className="home_sidebar" aria-label={t("common.recent")}>
        {/* The column reaches the top of the screen: the logo and the button that folds it
            sit here, and the screen's header starts beside it. */}
        <div className="sidebar_head">
          <Link className="brand" href="/" onClick={() => send("logo_clicked")}>
            {t("common.brand")}
          </Link>
          <button
            className="icon_button"
            aria-label={t("common.menu")}
            aria-expanded
            onClick={() => state.toggle(false)}
          >
            <Icon name="menu" />
          </button>
        </div>
        {/* Until the room is read it is not known whether tabs or the heading belong here. */}
        {collection !== "loading" && (tabs || <h2>{t("common.recent")}</h2>)}
        {collection === "loading" ? (
          <Loading />
        ) : collecting ? (
          <Collection
            roomId={currentId!}
            visible={state.open && !state.drawerOpen}
          />
        ) : (
          <RecentChats
            currentId={currentId}
            onNavigate={onNavigate}
            onDelete={setDeleteTarget}
            watching={state.open && !state.drawerOpen}
          />
        )}
      </aside>
      {state.drawerOpen && (
        <Modal
          drawer
          title={t("common.recent")}
          titleContent={drawerTitle}
          onClose={() => state.toggle(false)}
        >
          {tabs}
          {collection === "loading" ? (
            <Loading />
          ) : collecting ? (
            <Collection roomId={currentId!} visible />
          ) : (
            <RecentChats
              currentId={currentId}
              onNavigate={() => {
                onNavigate?.();
                state.closeDrawer();
              }}
              onDelete={(chat) => {
                state.closeDrawer();
                setDeleteTarget(chat);
              }}
            />
          )}
        </Modal>
      )}
      {deleteTarget && (
        <DeleteChatModal
          chat={deleteTarget}
          currentId={currentId}
          onClose={() => setDeleteTarget(null)}
          onDeleted={onDeleted}
        />
      )}
    </>
  );
}
