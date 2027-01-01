-- 20260930000025_own_schedule_only.sql
--
-- Some instructors see only their own diary: their own lessons and their own
-- unavailable time, not their colleagues'. Set per person with
-- users.own_schedule_only (on for Bilquis and Neelma, Jan 2027). Everyone
-- else, and every admin, still sees the whole schedule.
--
-- Enforced here in the read policies, not only hidden in the app. The
-- booking functions are SECURITY DEFINER and run as the owner, so capacity
-- and assignment still see everything.

alter table public.users
  add column if not exists own_schedule_only boolean not null default false;

/** False only for a signed-in non-admin limited to their own schedule. */
create or replace function public.sees_all_schedules()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select u.admin_access or not u.own_schedule_only from users u where u.id = auth.uid()),
    true);
$$;

revoke execute on function public.sees_all_schedules() from public, anon;
grant execute on function public.sees_all_schedules() to authenticated;

alter policy bookings_select_all on public.bookings
  using ((instructor_id is not null or is_admin())
         and (sees_all_schedules() or instructor_id = auth.uid() or created_by = auth.uid()));

alter policy availability_select_all on public.availability_blocks
  using (sees_all_schedules() or instructor_id = auth.uid());

update public.users set own_schedule_only = true where username in ('bilquis', 'neelma');
