-- Fixture for the legacy PIN hash migration.
insert into public.restaurants(id) values ('95000000-0000-0000-0000-000000000009');
insert into public.restaurant_app_state(restaurant_id,payload,revision)
values (
 '95000000-0000-0000-0000-000000000009',
 jsonb_build_object(
   'employees',jsonb_build_array(jsonb_build_object('id','invite_old_001','firstName','Test')),
   'employeeInvitations',jsonb_build_object(
     'invite_old_001',jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','invite_old_001','employee',jsonb_build_object('firstName','Test')),
     'invite_new_001',jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','invite_new_001','employee',jsonb_build_object('firstName','New')),
     'invite_bad_001',jsonb_build_object('type','atlas-employee-demo','version',1,'inviteId','invite_bad_001','employee',jsonb_build_object('firstName','Malformed'))
   ),
   'employeePinHashes',jsonb_build_object('invite_old_001',repeat('a',64),'orphan_pin_001',repeat('d',64),'invite_bad_001','not-a-valid-hash'),
   'employeePinConfigured',jsonb_build_object('stale_invite_001',true,'invite_bad_001',true),
   'preservedField','keep-me'
 ),
 10
);

-- The migration is applied by the workflow after this fixture is inserted.
