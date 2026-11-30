import Link from "next/link";

const text = {
  en: { title: "MediaApp documentation", open: "Read the docs" },
  ar: { title: "توثيق MediaApp", open: "اقرأ التوثيق" },
} as const;

export default async function HomePage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const t = lang === "ar" ? text.ar : text.en;
  const docsUrl = lang === "ar" ? "/ar/docs" : "/docs";

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
      <h1 className="text-2xl font-bold">{t.title}</h1>
      <Link href={docsUrl} className="underline">
        {t.open}
      </Link>
    </main>
  );
}
