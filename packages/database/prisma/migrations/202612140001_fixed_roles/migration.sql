BEGIN;

CREATE TYPE "RoleCode" AS ENUM ('SUPER_ADMIN', 'DEPARTMENT_DIRECTOR', 'DOCTOR', 'NURSE');

CREATE TABLE "roles" (
  "code" "RoleCode" PRIMARY KEY,
  "display_name" TEXT NOT NULL,
  CONSTRAINT "roles_fixed_identity" CHECK (
    (code = 'SUPER_ADMIN' AND display_name = '超级管理员') OR
    (code = 'DEPARTMENT_DIRECTOR' AND display_name = '科室主任') OR
    (code = 'DOCTOR' AND display_name = '医生') OR
    (code = 'NURSE' AND display_name = '护士')
  )
);
CREATE UNIQUE INDEX "roles_display_name_key" ON "roles" ("display_name");

INSERT INTO "roles" ("code", "display_name") VALUES
  ('SUPER_ADMIN', '超级管理员'),
  ('DEPARTMENT_DIRECTOR', '科室主任'),
  ('DOCTOR', '医生'),
  ('NURSE', '护士');

REVOKE ALL ON "roles" FROM PUBLIC, hos_app;
GRANT SELECT ON "roles" TO hos_app;

COMMIT;
