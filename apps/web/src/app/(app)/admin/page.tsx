import Link from "next/link";
import { ListAdminUsersQuery, MAX_ADMIN_EMAIL_PREFIX_LENGTH } from "@devws/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { listAdminUsers } from "@/modules/plans/admin";
import { PLAN_CATALOG } from "@/modules/plans/catalog";
import { requireAdminPage } from "./require-admin-page";

function searchLink(emailPrefix: string, cursor: string) {
  return `/admin?${new URLSearchParams({ emailPrefix, cursor })}`;
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ emailPrefix?: string | string[]; cursor?: string | string[] }>;
}) {
  await requireAdminPage();
  const parsed = ListAdminUsersQuery.safeParse(await searchParams);
  const emailPrefix = parsed.data?.emailPrefix ?? "";
  const result = await withPageErrors(async () => {
    if (!parsed.success) return null;
    try {
      return await listAdminUsers(parsed.data);
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") return null;
      throw error;
    }
  });

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <a href="/app/settings" className="w-fit underline underline-offset-4">
        Account settings
      </a>
      <h1 className="text-2xl font-semibold">Platform administration</h1>
      <Link href="/admin/feedback" prefetch={false} className="w-fit underline underline-offset-4">
        Feedback
      </Link>
      <form method="get" action="/admin" className="grid gap-2 sm:max-w-md">
        <Label htmlFor="email-prefix">Email prefix</Label>
        <Input
          id="email-prefix"
          name="emailPrefix"
          autoComplete="off"
          maxLength={MAX_ADMIN_EMAIL_PREFIX_LENGTH}
          defaultValue={emailPrefix}
        />
        <Button type="submit" className="justify-self-start">
          Search users
        </Button>
      </form>
      <section aria-labelledby="users-heading" className="grid gap-3">
        <h2 id="users-heading" className="text-lg font-semibold">
          Users
        </h2>
        {!result ? (
          <p>Enter a valid search or start from the first page.</p>
        ) : result.data.length === 0 ? (
          <p>No users found.</p>
        ) : (
          <ul className="grid gap-2">
            {result.data.map((user) => (
              <li key={user.id} className="grid gap-1 rounded-md border p-3 wrap-anywhere">
                <a
                  className="w-fit font-medium underline underline-offset-4"
                  href={`/admin/users/${user.id}`}
                >
                  {user.email}
                </a>
                <span>
                  {user.name} · {user.role === "ADMIN" ? "Platform admin" : "User"} ·{" "}
                  {PLAN_CATALOG[user.effectivePlan.plan].label}
                </span>
              </li>
            ))}
          </ul>
        )}
        <nav aria-label="User search pages" className="flex flex-wrap gap-4">
          {parsed.data?.cursor && (
            <a
              className="underline underline-offset-4"
              href={`/admin?${new URLSearchParams({ emailPrefix })}`}
            >
              First page
            </a>
          )}
          {result?.pagination.nextCursor && (
            <a
              className="underline underline-offset-4"
              href={searchLink(emailPrefix, result.pagination.nextCursor)}
            >
              Next page
            </a>
          )}
        </nav>
      </section>
    </main>
  );
}
