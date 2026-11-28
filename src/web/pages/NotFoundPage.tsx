import { Link } from 'react-router'

export function NotFoundPage() {
  return (
    <main className="mx-auto max-w-2xl p-8 font-sans text-slate-900">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <Link className="mt-4 inline-block text-blue-700 underline" to="/">
        Back to Lumen
      </Link>
    </main>
  )
}
