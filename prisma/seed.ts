// Idempotent seed: 3 services, 8 providers (quota 10), and the allocation
// rules from the assignment. Safe to run repeatedly – it upserts.
import { PrismaClient, RuleType } from "@prisma/client";
import { currentPeriod } from "../src/lib/period";

const prisma = new PrismaClient();

const SERVICES = [
  { id: 1, code: "SERVICE_1", name: "Service 1" },
  { id: 2, code: "SERVICE_2", name: "Service 2" },
  { id: 3, code: "SERVICE_3", name: "Service 3" },
];

// provider -> services offered
const PROVIDER_SERVICES: Record<number, number[]> = {
  1: [1, 3],
  2: [1, 3],
  3: [1, 3],
  4: [1, 3],
  5: [2, 3],
  6: [2, 3],
  7: [2, 3],
  8: [2, 3],
};

// service -> rules. Rotation pools are listed in round-robin order.
const RULES: Record<number, { mandatory: number[]; rotation: number[] }> = {
  1: { mandatory: [1], rotation: [2, 3, 4] },
  2: { mandatory: [5], rotation: [6, 7, 8] },
  3: { mandatory: [1, 4], rotation: [2, 3, 5, 6, 7, 8] },
};

async function main() {
  const period = currentPeriod();

  for (const s of SERVICES) {
    await prisma.service.upsert({
      where: { id: s.id },
      update: { code: s.code, name: s.name, providersPerLead: 3 },
      create: { ...s, providersPerLead: 3 },
    });
    await prisma.rotationState.upsert({
      where: { serviceId: s.id },
      update: {},
      create: { serviceId: s.id, cursor: 0 },
    });
  }

  for (let id = 1; id <= 8; id++) {
    await prisma.provider.upsert({
      where: { id },
      update: {},
      create: {
        id,
        name: `Provider ${id}`,
        email: `provider${id}@prowider.test`,
        monthlyQuota: 10,
        quotaUsed: 0,
        quotaPeriod: period,
      },
    });
    for (const serviceId of PROVIDER_SERVICES[id]) {
      await prisma.providerService.upsert({
        where: { providerId_serviceId: { providerId: id, serviceId } },
        update: {},
        create: { providerId: id, serviceId },
      });
    }
  }

  for (const [serviceIdStr, rule] of Object.entries(RULES)) {
    const serviceId = Number(serviceIdStr);
    const rows = [
      ...rule.mandatory.map((providerId, position) => ({ providerId, type: RuleType.MANDATORY, position })),
      ...rule.rotation.map((providerId, position) => ({ providerId, type: RuleType.ROTATION, position })),
    ];
    for (const r of rows) {
      await prisma.allocationRule.upsert({
        where: { serviceId_providerId: { serviceId, providerId: r.providerId } },
        update: { type: r.type, position: r.position },
        create: { serviceId, ...r },
      });
    }
  }

  await prisma.appSetting.upsert({
    where: { key: "simulate_email_failure" },
    update: {},
    create: { key: "simulate_email_failure", value: "false" },
  });

  console.log("Seed complete: 3 services, 8 providers, allocation rules.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
