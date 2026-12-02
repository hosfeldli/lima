# Party budget

Budget {{budget := 120}} for {{guests := 4 in 1..12}} guests, step two: {{tables := 2 in 0..10 step 2}}.

Vegan menu {{vegan := yes}} and size {{size := medium in small=1, medium=1.5, large=2}}.

Party day {{party := 2027-03-14}}.

Each pays {{each = budget / guests as $}}, scaled {{each * size as $}}, eggs {{if(vegan, 0, guests * 2) as int}}.

Progress {{done / tasks as progress}} and a percent {{done / tasks * 100 as %}}.

{{button "Reset guests": guests = 4}}

Rate {{rate := live "https://api.example.com/rates.json" at rates.EUR}} and {{shared := from "Trip plan"}}.

A broken one shows why: {{missing * 2}}.

- [x] Invite friends
- [ ] Order cake
