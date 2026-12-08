import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRole, getCurrentUser } from "@/lib/dal";
import { sitePath } from "@/lib/site";
import { Card } from "@/components/ui";
import { CheckboxMultiSelect } from "@/components/checkbox-multi-select";
import { paramList } from "@/lib/search-params";
import { DocumentRow } from "./document-row";

export default async function AdminDocumentsPage(props: PageProps<"/admin/documents">) {
  const session = await requireRole("ADMIN", "SUPERADMIN");
  const viewer = await getCurrentUser();
  const viewerTimezone = viewer?.timezone ?? "UTC";
  const searchParams = await props.searchParams;
  const studentIds = paramList(searchParams.student);
  const professorIds = paramList(searchParams.professor);
  const kinds = paramList(searchParams.kind).filter((k): k is "TEST" | "ANSWER" => k === "TEST" || k === "ANSWER");

  const bookingWhere: Prisma.BookingWhereInput = {
    professor: { site: session.site },
    ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
    ...(professorIds.length > 0 ? { professorId: { in: professorIds } } : {}),
  };
  const where: Prisma.AttachmentWhereInput = {
    booking: bookingWhere,
    ...(kinds.length > 0 ? { kind: { in: kinds } } : {}),
  };

  const [attachments, filterStudents, filterProfessors] = await Promise.all([
    prisma.attachment.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 300,
      include: {
        booking: { include: { student: true, professor: true } },
        uploadedBy: { select: { name: true } },
      },
    }),
    prisma.user.findMany({
      where: { role: "STUDENT", site: session.site, bookingsAsStudent: { some: { attachments: { some: {} } } } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.user.findMany({
      where: { role: "PROFESSOR", site: session.site, bookingsAsProfessor: { some: { attachments: { some: {} } } } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const hasFilters = Boolean(studentIds.length > 0 || professorIds.length > 0 || kinds.length > 0);
  const clearHref = sitePath(session.site, "/admin/documents");

  return (
    <div>
      <h1 className="text-2xl font-semibold">Documents</h1>
      <p className="mt-1 text-sm text-black/60 dark:text-white/60">
        Every document and answer shared on a booking, across every student and professor — up to 300 shown, most
        recent first. Deleting one here removes it permanently, including the underlying file.
      </p>

      <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
        <div className="w-56">
          <label htmlFor="student" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Student
          </label>
          <CheckboxMultiSelect
            name="student"
            options={filterStudents.map((s) => ({ value: s.id, label: s.name }))}
            defaultSelected={studentIds}
            placeholder="All students"
          />
        </div>
        <div className="w-56">
          <label htmlFor="professor" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Professor
          </label>
          <CheckboxMultiSelect
            name="professor"
            options={filterProfessors.map((p) => ({ value: p.id, label: p.name }))}
            defaultSelected={professorIds}
            placeholder="All professors"
          />
        </div>
        <div className="w-44">
          <label htmlFor="kind" className="mb-1 block text-xs font-medium text-black/60 dark:text-white/60">
            Kind
          </label>
          <CheckboxMultiSelect
            name="kind"
            options={[
              { value: "TEST", label: "Document" },
              { value: "ANSWER", label: "Answer" },
            ]}
            defaultSelected={kinds}
            placeholder="All kinds"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600"
        >
          Filter
        </button>
        {hasFilters && (
          <a href={clearHref} className="text-sm font-medium text-black/50 hover:underline dark:text-white/50">
            Clear filters
          </a>
        )}
      </form>

      <Card className="mt-6 overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-black/10 text-xs uppercase text-black/50 dark:border-white/10 dark:text-white/50">
            <tr>
              <th className="px-4 py-2">File</th>
              <th className="px-4 py-2">Kind</th>
              <th className="px-4 py-2">Student</th>
              <th className="px-4 py-2">Professor</th>
              <th className="px-4 py-2">Uploaded by</th>
              <th className="px-4 py-2">Uploaded</th>
              <th className="px-4 py-2">Actions</th>
            </tr>
          </thead>
          <tbody className="px-4">
            {attachments.map((a) => (
              <DocumentRow key={a.id} attachment={a} viewerTimezone={viewerTimezone} />
            ))}
            {attachments.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-black/50 dark:text-white/50">
                  {hasFilters ? "No documents match your filters." : "No documents shared yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
