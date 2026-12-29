import { ru } from '@motoservice/i18n';
import { Link } from '@tanstack/react-router';

export function NotFoundPage() {
  return (
    <div className="flex flex-col items-start gap-3">
      <h1 className="text-xl font-semibold">{ru.app.notFound.heading}</h1>
      <Link to="/" className="text-link underline-offset-4 hover:underline">
        {ru.app.notFound.backHome}
      </Link>
    </div>
  );
}
