-- 20260930000023_booking_paid_flag.sql
--
-- Instructors track who has paid for lessons booked by phone or in person
-- (what they used to write in their paper diary). Online bookings are paid
-- through Stripe before they exist, so the app shows those as "Paid online"
-- whatever this flag says.
--
-- Changing it fires no customer email: the bookings trigger only emails on
-- status, instructor or time changes. Who may change it follows the existing
-- bookings_update policy (the lesson's instructor, its creator, or an admin).

alter table public.bookings
  add column if not exists paid boolean not null default false;
