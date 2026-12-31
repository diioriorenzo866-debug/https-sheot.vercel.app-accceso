insert into public.ac_services (slug, category, title, amount_ars, active)
values ('vela-de-los-deseos', 'donacion', 'La Vela de los Deseos', 1, true)
on conflict (slug) do update
set category = excluded.category,
    title = excluded.title,
    amount_ars = excluded.amount_ars,
    active = true;