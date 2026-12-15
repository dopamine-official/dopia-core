import { notFound } from "next/navigation";
import { AdminModels } from "@/components/admin-models";
export default function Page() {
  // The admin screen exists only on prod; the dev deployment sets this (CHAT web 2-2-8, 6-2).
  if (process.env.NEXT_PUBLIC_ADMIN === "off") notFound();
  return <AdminModels />;
}
