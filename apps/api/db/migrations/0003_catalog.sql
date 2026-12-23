-- 0003_catalog.sql
-- Catalog: 2 tables. vehicle_classes is the only seeded lookup (nine calculator codes, verbatim).

create table catalog.vehicle_classes (
  vehicle_class_code text     not null,
  vehicle_class_label text    not null,
  sort_order         smallint not null,
  constraint pk_vehicle_classes primary key (vehicle_class_code),
  constraint uq_vehicle_classes_sort_order unique (sort_order),
  constraint ck_vehicle_classes_vehicle_class_code check (vehicle_class_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_vehicle_classes_vehicle_class_label check (btrim(vehicle_class_label) <> '')
);
create trigger trigger_vehicle_classes_no_delete before delete on catalog.vehicle_classes
  for each row execute function platform.forbid_delete();

insert into catalog.vehicle_classes (vehicle_class_code, vehicle_class_label, sort_order) values
  ('two-wheeler',         'Two Wheeler',        1),
  ('two-wheeler-pcv',     'Two Wheeler PCV',    2),
  ('gcv-three-wheeler',   'GCV Three Wheeler',  3),
  ('pcv-three-wheeler',   'PCV Three Wheeler',  4),
  ('gcv-four-wheeler',    'GCV Four Wheeler',   5),
  ('misc-d',              'Misc-D',             6),
  ('private-car',         'Private Car',        7),
  ('pcv-bus',             'PCV Bus',            8),
  ('pcv-taxi',            'PCV Taxi',           9);

create table catalog.insurers (
  insurer_id        uuid        not null default platform.uuid_v7(),
  slug              text        not null,
  insurer_name          text        not null,
  lines_of_business     text[]      not null,
  logo_object_key       text,
  aliases               text[]      not null default '{}',
  merged_into_insurer_id uuid,
  is_active             boolean     not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint pk_insurers primary key (insurer_id),
  constraint uq_insurers_slug unique (slug),
  constraint fk_insurers_merged_into_insurer_id foreign key (merged_into_insurer_id) references catalog.insurers (insurer_id) on delete restrict,
  constraint ck_insurers_slug check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_insurers_insurer_name check (btrim(insurer_name) <> ''),
  constraint ck_insurers_lines_of_business check (cardinality(lines_of_business) >= 1 and lines_of_business <@ array['motor', 'health', 'non_motor']::text[]),
  constraint ck_insurers_aliases check (not ('' = any (aliases))),
  constraint ck_insurers_merged_not_self check (merged_into_insurer_id is null or merged_into_insurer_id <> insurer_id)
);
create index ix_insurers_merged_into_insurer_id on catalog.insurers (merged_into_insurer_id);
create trigger trigger_insurers_updated_at before update on catalog.insurers
  for each row execute function platform.set_updated_at();
create trigger trigger_insurers_freeze before update on catalog.insurers
  for each row execute function platform.freeze_columns('insurer_id', 'slug', 'created_at');

-- ================================================================ comments
comment on table catalog.vehicle_classes is 'Lookup of the nine vehicle classes used by the calculator, booking and commission (code, display label, sort order). Seeded by this migration and verified by the seed runner; rows are never deleted; label and sort order are editable by staff. The abbreviations PCV (passenger carrying vehicle), GCV (goods carrying vehicle) and Misc-D in codes and labels are inherited from the reference lists; their expansion is to be confirmed.';
comment on column catalog.vehicle_classes.vehicle_class_code is 'Primary key and the value every other table stores in a vehicle_class_code column: lower-case slug of letters, digits and hyphens, for example private-car or gcv-four-wheeler. Also the slug used in the API.';
comment on column catalog.vehicle_classes.vehicle_class_label is 'Display name shown in the UI, for example Private Car; never empty.';
comment on column catalog.vehicle_classes.sort_order is 'Position of the class in lists, 1 upwards; unique.';

comment on table catalog.insurers is 'Insurer master shared by the calculator and the MIS: one row per insurer with the lines of business it serves. Admin-editable by staff (name, lines, logo, active flag); slug and id are immutable. Seeded by the seed runner from db/seeds/insurers.json.';
comment on column catalog.insurers.insurer_id is 'Primary key, UUID v7. Immutable.';
comment on column catalog.insurers.slug is 'Stable lower-case URL-safe key of the insurer (letters, digits, hyphens); unique and immutable. Used by the seed runner to match rows.';
comment on column catalog.insurers.insurer_name is 'Display name of the insurer, never empty.';
comment on column catalog.insurers.lines_of_business is 'Lines of business the insurer serves; non-empty array of: motor, health, non_motor.';
comment on column catalog.insurers.logo_object_key is 'Key of the logo file in private object storage. NULL means no logo uploaded.';
comment on column catalog.insurers.aliases is 'Alternative insurer names or legacy aliases matched during bulk imports (non-empty strings). Admin-editable.';
comment on column catalog.insurers.merged_into_insurer_id is 'Successor insurer id when this legacy insurer merged into another active insurer. NULL for standalone insurers.';
comment on column catalog.insurers.is_active is 'True when the insurer is currently offered; false hides it from new selections while preserving historical bookings.';
comment on column catalog.insurers.created_at is 'UTC instant the row was created; set by the database, immutable.';
comment on column catalog.insurers.updated_at is 'UTC instant of the last change; maintained by trigger.';

select platform.comment_unlabelled_objects();
comment on column catalog.insurers.updated_at is 'UTC instant of the last change; maintained by trigger.';

select platform.comment_unlabelled_objects();
