import type { Metadata } from "next";
import ConfirmEmail from '../../components/ConfirmEmail';

export const metadata: Metadata = { title: "Confirmer l’adresse e-mail | Mairie360", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default async function ConfirmEmailPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return <ConfirmEmail token={typeof token === "string" ? token : undefined} />;
}
