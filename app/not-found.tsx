import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="min-h-screen grid place-items-center p-6 text-center">
      <div>
        <h1 className="text-[20px] font-semibold">Page not found</h1>
        <p className="text-muted mt-1">That page does not exist in this example.</p>
        <Link href="/" className="btn btn-ink mt-4 inline-flex">Back to coverage</Link>
      </div>
    </main>
  );
}
