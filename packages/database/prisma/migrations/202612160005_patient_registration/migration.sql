-- 自助注册时可暂不填写出生日期，空值与未满一岁区分。
ALTER TABLE "patients" ALTER COLUMN "age" DROP NOT NULL;
