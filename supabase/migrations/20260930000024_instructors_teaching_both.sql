-- 20260930000024_instructors_teaching_both.sql
--
-- An instructor can teach both gearboxes (users.transmission = 'both'), so
-- they count towards manual AND automatic availability.
--
-- The catch: one person can only be in one car. Manual lessons are put on an
-- instructor the moment they are held, while automatic lessons wait
-- unassigned for staff. So a "both" instructor is only given a manual lesson
-- when the automatic pool can spare them (automatic capacity stays above
-- zero without them); otherwise an automatic customer who has already paid
-- could be left with nobody. Manual-only instructors are always tried first.

alter table public.users drop constraint if exists users_transmission_check;
alter table public.users
  add constraint users_transmission_check
  check (transmission in ('manual', 'automatic', 'both'));

/** Instructors free for the whole range; p_transmission null = any gearbox. */
create or replace function public.free_instructor_count(
  p_start          timestamptz,
  p_end            timestamptz,
  p_ignore_booking uuid,
  p_transmission   text
)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::int
  from users u
  where u.role = 'instructor'
    and (p_transmission is null or u.transmission in (p_transmission, 'both'))
    and instructor_is_free(u.id, p_start, p_end, p_ignore_booking);
$$;

/**
 * Places left at [start, end) for one gearbox. <= 0 means full.
 *   automatic: free automatic-capable instructors minus automatic lessons
 *              still waiting for an instructor.
 *   manual:    free manual-only instructors, plus free "both" instructors
 *              the automatic pool can spare.
 */
create or replace function public.slot_capacity(
  p_start          timestamptz,
  p_end            timestamptz,
  p_ignore_booking uuid,
  p_transmission   text
)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_transmission = 'manual' then
      (select count(*)::int from users u
        where u.role = 'instructor' and u.transmission = 'manual'
          and instructor_is_free(u.id, p_start, p_end, p_ignore_booking))
      + least(
          (select count(*)::int from users u
            where u.role = 'instructor' and u.transmission = 'both'
              and instructor_is_free(u.id, p_start, p_end, p_ignore_booking)),
          greatest(slot_capacity(p_start, p_end, p_ignore_booking, 'automatic'), 0))
    else
      free_instructor_count(p_start, p_end, p_ignore_booking, p_transmission)
      - (select count(*)::int
           from bookings b
          where b.instructor_id is null
            and b.id is distinct from p_ignore_booking
            and booking_is_active(b.status, b.hold_expires_at)
            and tstzrange(b.start_time, b.end_time, '[)') && tstzrange(p_start, p_end, '[)'))
  end;
$$;

/** Picks the instructor for a manual lesson (null if none can take it). */
create or replace function public.pick_manual_instructor(
  p_start timestamptz,
  p_end   timestamptz
)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.id
  from users u
  where u.role = 'instructor'
    and u.transmission in ('manual', 'both')
    and instructor_is_free(u.id, p_start, p_end)
    and (u.transmission = 'manual'
         or slot_capacity(p_start, p_end, null, 'automatic') > 0)
  order by (u.transmission = 'manual') desc, u.name
  limit 1;
$$;

/** Instructors free for exactly this booking's time who teach its gearbox. */
create or replace function public.free_instructors_for_booking(p_booking_id uuid)
returns table (id uuid, name text, previous boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  bk      bookings;
  v_prev  uuid;
  v_trans text;
begin
  if not is_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  select * into bk from bookings where bookings.id = p_booking_id;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  select o.transmission into v_trans from orders o where o.id = bk.order_id;

  select p.instructor_id into v_prev
  from bookings p
  where p.customer_id = bk.customer_id
    and bk.customer_id is not null
    and p.id <> bk.id
    and p.instructor_id is not null
    and p.status = 'confirmed'
  order by p.start_time desc
  limit 1;

  return query
  select u.id, u.name, u.id = v_prev
  from users u
  where u.role = 'instructor'
    and (v_trans is null or u.transmission in (v_trans, 'both'))
    and u.id is distinct from bk.instructor_id
    and instructor_is_free(u.id, bk.start_time, bk.end_time, bk.id)
  order by (u.id = v_prev) desc nulls last, u.name;
end;
$$;
