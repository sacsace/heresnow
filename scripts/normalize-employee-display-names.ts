/**
 * Employee.name 영문 구간을 Title Case로 정규화한다.
 * 사용: npx tsx scripts/normalize-employee-display-names.ts
 * Railway: DATABASE_URL=$DATABASE_PUBLIC_URL npx tsx ...
 */
import { PrismaClient } from "@prisma/client";
import { formatPersonDisplayName } from "../lib/formatPersonDisplayName";

const prisma = new PrismaClient();

async function main() {
  const rows = await prisma.employee.findMany({
    select: { id: true, name: true, companyId: true },
    orderBy: { name: "asc" },
  });

  let updated = 0;
  let unchanged = 0;
  const samples: { before: string; after: string }[] = [];

  for (const row of rows) {
    const next = formatPersonDisplayName(row.name);
    if (next === row.name) {
      unchanged++;
      continue;
    }
    await prisma.employee.update({
      where: { id: row.id },
      data: { name: next },
    });
    updated++;
    if (samples.length < 30) {
      samples.push({ before: row.name, after: next });
    }
  }

  console.log(`total=${rows.length} updated=${updated} unchanged=${unchanged}`);
  for (const s of samples) {
    console.log(`  "${s.before}" → "${s.after}"`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
