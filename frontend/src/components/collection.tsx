"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { collectionSchema } from "@/lib/contracts";
import { useSession } from "./providers";
import { ErrorState, Loading, Modal } from "./ui";

/**
 * The pictures of the room's character, in the creator's order: one the member has been shown
 * in a reply is there, any other is a black slot with a question mark (CHAT WEB 2-2-2).
 */
export function Collection({
  roomId,
  visible,
}: {
  roomId: string;
  // False while the sidebar is folded: nothing is asked for until it is back in sight.
  visible: boolean;
}) {
  const { account, t } = useSession();
  const [viewing, setViewing] = useState<string | null>(null);
  const result = useQuery({
    queryKey: ["collection", account.account_id, roomId],
    queryFn: ({ signal }) =>
      api(`/chats/${roomId}/collection`, collectionSchema, { signal }),
    enabled: visible,
    // Read again each time it comes into sight; the last answer shows until the new one.
    staleTime: 0,
  });
  if (result.data) {
    const { images, removed_images } = result.data;
    return (
      <>
        <p className="collection_count">
          {t("chat.collection_count", {
            total: images.length,
            collected: images.filter((image) => image.image_url).length,
          })}
        </p>
        <ul className="collection_grid">
          {/* Pictures since taken off the character come last and are not counted. */}
          {[...images, ...removed_images].map((image, index) => (
            <li key={index}>
              {image.image_url ? (
                <button
                  type="button"
                  aria-label={t("chat.collection_view")}
                  onClick={() => setViewing(image.image_url)}
                >
                  <img src={image.image_url} alt="" loading="lazy" />
                </button>
              ) : (
                <span role="img" aria-label={t("chat.collection_locked")}>
                  ?
                </span>
              )}
            </li>
          ))}
        </ul>
        {viewing && (
          <Modal
            title={t("chat.collection_view")}
            className="image_viewer"
            onClose={() => setViewing(null)}
          >
            <img src={viewing} alt="" />
          </Modal>
        )}
      </>
    );
  }
  if (result.isError)
    return (
      <ErrorState error={result.error} retry={() => void result.refetch()} />
    );
  return <Loading />;
}
