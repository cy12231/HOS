BEGIN;
ALTER TABLE roles DROP CONSTRAINT roles_fixed_identity;
ALTER TABLE roles ADD CONSTRAINT roles_fixed_identity CHECK (
  (code='SUPER_ADMIN' AND display_name='超级管理员') OR
  (code='DEPARTMENT_DIRECTOR' AND display_name='科室主任') OR
  (code='DOCTOR' AND display_name='医生') OR
  (code='NURSE' AND display_name='护士') OR
  (code='CASHIER' AND display_name='收费员')
);
INSERT INTO roles (code,display_name) VALUES ('CASHIER','收费员');
INSERT INTO role_policies (role,denied) SELECT 'CASHIER','["账号激活","退费确认"]'::jsonb WHERE EXISTS (SELECT 1 FROM hospitals);
-- AlterTable
ALTER TABLE "hospitals" ADD COLUMN     "checkInMinutes" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "holdMinutes" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "departments" ADD COLUMN     "clinicEnabled" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "user_departments" ADD COLUMN     "examAllowed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "intro" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "triage" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "encounters" ADD COLUMN     "calledAt" TIMESTAMPTZ(3),
ADD COLUMN     "cancelledAt" TIMESTAMPTZ(3),
ADD COLUMN     "finishedAt" TIMESTAMPTZ(3),
ADD COLUMN     "registrationId" UUID;

-- CreateTable
CREATE TABLE "charge_items" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "charge_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charge_prices" (
    "itemId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "actor" TEXT NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charge_prices_pkey" PRIMARY KEY ("itemId","version")
);

-- CreateTable
CREATE TABLE "cashier_windows" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "departmentId" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "cashier_windows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outpatient_slots" (
    "id" UUID NOT NULL,
    "shiftId" UUID,
    "departmentId" UUID NOT NULL,
    "doctorId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "start" TEXT NOT NULL,
    "end" TEXT NOT NULL,
    "room" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "itemId" UUID NOT NULL,
    "fee" INTEGER NOT NULL,
    "feeName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT '草稿',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "outpatient_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "registrations" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "slotId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "queueNo" INTEGER,
    "activeKey" TEXT,

    CONSTRAINT "registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_orders" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "registrationId" UUID,
    "entryId" UUID,
    "patientId" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "billId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "ticket" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "windowId" UUID NOT NULL,
    "windowName" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_closings" (
    "id" UUID NOT NULL,
    "actor" TEXT NOT NULL,
    "windowId" UUID NOT NULL,
    "windowName" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "net" INTEGER NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_closings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_accounts" (
    "patientId" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "patient_accounts_pkey" PRIMARY KEY ("patientId")
);

-- CreateTable
CREATE TABLE "patient_events" (
    "id" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_releases" (
    "id" UUID NOT NULL,
    "encounterId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "authorId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMPTZ(3),
    "reason" TEXT,
    "activeKey" TEXT,

    CONSTRAINT "clinical_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_CashWindowToUser" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_CashWindowToUser_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "charge_items_code_key" ON "charge_items"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cashier_windows_name_key" ON "cashier_windows"("name");

-- CreateIndex
CREATE INDEX "outpatient_slots_departmentId_day_idx" ON "outpatient_slots"("departmentId", "day");

-- CreateIndex
CREATE INDEX "outpatient_slots_doctorId_day_idx" ON "outpatient_slots"("doctorId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "registrations_number_key" ON "registrations"("number");

-- CreateIndex
CREATE UNIQUE INDEX "registrations_activeKey_key" ON "registrations"("activeKey");

-- CreateIndex
CREATE INDEX "registrations_patientId_status_idx" ON "registrations"("patientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "registrations_slotId_queueNo_key" ON "registrations"("slotId", "queueNo");

-- CreateIndex
CREATE UNIQUE INDEX "billing_orders_number_key" ON "billing_orders"("number");

-- CreateIndex
CREATE UNIQUE INDEX "billing_orders_registrationId_key" ON "billing_orders"("registrationId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_orders_entryId_key" ON "billing_orders"("entryId");

-- CreateIndex
CREATE INDEX "billing_orders_patientId_status_idx" ON "billing_orders"("patientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_ticket_key" ON "payment_events"("ticket");

-- CreateIndex
CREATE INDEX "payment_events_day_actor_windowId_idx" ON "payment_events"("day", "actor", "windowId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_billId_kind_key" ON "payment_events"("billId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "daily_closings_day_actor_windowId_key" ON "daily_closings"("day", "actor", "windowId");

-- CreateIndex
CREATE INDEX "patient_events_patientId_time_idx" ON "patient_events"("patientId", "time");

-- CreateIndex
CREATE UNIQUE INDEX "clinical_releases_activeKey_key" ON "clinical_releases"("activeKey");

-- CreateIndex
CREATE UNIQUE INDEX "clinical_releases_source_version_key" ON "clinical_releases"("source", "version");

-- CreateIndex
CREATE INDEX "_CashWindowToUser_B_index" ON "_CashWindowToUser"("B");

-- CreateIndex
CREATE UNIQUE INDEX "encounters_registrationId_key" ON "encounters"("registrationId");

-- AddForeignKey
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "registrations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_prices" ADD CONSTRAINT "charge_prices_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "charge_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashier_windows" ADD CONSTRAINT "cashier_windows_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outpatient_slots" ADD CONSTRAINT "outpatient_slots_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outpatient_slots" ADD CONSTRAINT "outpatient_slots_doctorId_departmentId_fkey" FOREIGN KEY ("doctorId", "departmentId") REFERENCES "user_departments"("userId", "departmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outpatient_slots" ADD CONSTRAINT "outpatient_slots_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "charge_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "outpatient_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "registrations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "clinical_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_billId_fkey" FOREIGN KEY ("billId") REFERENCES "billing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_accounts" ADD CONSTRAINT "patient_accounts_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_events" ADD CONSTRAINT "patient_events_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_releases" ADD CONSTRAINT "clinical_releases_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_CashWindowToUser" ADD CONSTRAINT "_CashWindowToUser_A_fkey" FOREIGN KEY ("A") REFERENCES "cashier_windows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_CashWindowToUser" ADD CONSTRAINT "_CashWindowToUser_B_fkey" FOREIGN KEY ("B") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE charge_items ADD CONSTRAINT charge_price_valid CHECK (price >= 0);
ALTER TABLE outpatient_slots ADD CONSTRAINT slot_valid CHECK (capacity > 0 AND "start" < "end" AND fee >= 0);
ALTER TABLE billing_orders ADD CONSTRAINT bill_valid CHECK (amount >= 0 AND num_nonnulls("registrationId","entryId")=1);
GRANT SELECT, INSERT, UPDATE ON charge_items, cashier_windows, outpatient_slots, registrations, billing_orders TO hos_app;
GRANT SELECT, INSERT, DELETE ON "_CashWindowToUser" TO hos_app;
GRANT SELECT, INSERT ON charge_prices, patient_events, clinical_releases TO hos_app;
GRANT UPDATE ("withdrawnAt",reason,"activeKey") ON clinical_releases TO hos_app;
GRANT SELECT, UPDATE ON patient_accounts TO hos_app;
GRANT SELECT ON payment_events, daily_closings TO hos_app;
COMMIT;
