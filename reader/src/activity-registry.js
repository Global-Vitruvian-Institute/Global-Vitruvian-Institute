/** Server enforcement projection of the validated Markdown catalog. No parallel seed list. */
export function activityRegistrySql(definitions) {
  const quote = value => `'${String(value).replaceAll("'", "''")}'`;
  const array = values => `array[${values.map(quote).join(', ')}]::text[]`;
  const rows = definitions.map(definition => `(${[
    quote(definition.id), quote(definition.availability), quote(definition.access),
    quote(definition.restrictions.start), quote(definition.coordination),
    array(definition.completionMethods),
    array(definition.requirements.filter(r => r.kind === 'requirement').map(r => r.key ?? r.text)),
    array([...new Set([...definition.qualificationIds, ...definition.restrictions.qualificationIds])]),
  ].join(', ')})`);
  return `-- Generated from activities/*.md. Apply with a database owner after migration 0006.
-- Re-run with each catalog release; never edit or duplicate this catalog by hand.
begin;
-- Withdraw removed offers without deleting historical instance references.
update public.learning_definitions set availability = 'example';
${rows.length ? `insert into public.learning_definitions
(id, availability, access, start, coordination, completion_methods, required_acknowledgements, qualification_ids)
values\n${rows.join(',\n')}
on conflict (id) do update set
 availability = excluded.availability, access = excluded.access, start = excluded.start,
 coordination = excluded.coordination, completion_methods = excluded.completion_methods,
 required_acknowledgements = excluded.required_acknowledgements, qualification_ids = excluded.qualification_ids;` : '-- No published activities.'}
commit;
`;
}
