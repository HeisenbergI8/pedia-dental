import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PersonScreen } from "@/features/welcome/components/person-screen";
import { PEOPLE, personById } from "@/features/welcome/content";

type Props = { params: Promise<{ person: string }> };

export const generateStaticParams = () => PEOPLE.map((p) => ({ person: p.id }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const person = personById((await params).person);
  return { title: `${person?.name ?? "Welcome"} · Primolar`, robots: { index: false } };
}

export default async function Page({ params }: Props) {
  const person = personById((await params).person);
  // A mistyped link still gets them to the question, never to a dead end.
  if (!person) redirect("/welcome");
  return <PersonScreen person={person} />;
}
