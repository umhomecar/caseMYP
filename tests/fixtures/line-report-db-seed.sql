-- Synthetic users/cases for tests/line-report-db.test.mjs (fake names, fake LINE IDs).
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
insert into public.users(userid,username,name,role,status,password) values
  ('T-ADMIN','test_admin','แอดมินทดสอบ','Admin','active','x'),
  ('T-S1','test_sales1','เซลส์ทดสอบหนึ่ง','Sales','active','x'),
  ('T-S2','test_sales2','เซลส์ทดสอบสอง','Sales','active','x'),
  ('T-OFF','test_off','พนักงานลาออก','Sales','inactive','x');
insert into public.cases(caseid,customername,contact,report,status,sales,createdat,updatedat) values
  ('2612001','ลูกค้าทดสอบ ก','000','รีพอร์ตเดิม','รอข้อมูล','เซลส์ทดสอบหนึ่ง','01/12/2026 09:00:00','01/12/2026 09:00:00'),
  ('2611050','ลูกค้าทดสอบ ข','000','','ไปต่อได้','เซลส์ทดสอบสอง','15/11/2026 09:00:00','15/11/2026 09:00:00'),
  ('2512001','ลูกค้าทดสอบ ค','000',null,'จอง','เซลส์ทดสอบหนึ่ง','01/12/2025 09:00:00','01/12/2025 09:00:00'),
  ('2612099','ลูกค้าทดสอบ ลบแล้ว','000','x','รอข้อมูล','เซลส์ทดสอบหนึ่ง','01/12/2026 09:00:00','01/12/2026 09:00:00');
update public.cases set deleted_at=now() where caseid='2612099';
