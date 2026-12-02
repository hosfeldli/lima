# Interactive blocks

```calculator
{
  "title": "Recipe",
  "inputs": [
    {
      "id": "servings",
      "label": "Servings",
      "value": 4,
      "min": 1,
      "step": 1
    }
  ],
  "rows": [
    {
      "label": "Flour",
      "value": "250 * servings / 4",
      "unit": "g"
    },
    {
      "label": "Eggs",
      "value": "ceil(2 * servings / 4)",
      "decimals": 0
    }
  ],
  "note": "Written for 4 servings."
}
```

```chart
{"title":"Chart","values":[{"label":"A","value":3},{"label":"B","formula":"tasks"}]}
```

```chart
{"title":"Weekly","type":"line","values":[{"label":"Mon","value":2},{"label":"Tue","value":5}]}
```

```when
{"when":"guests > 6","markdown":"Rent **more chairs**."}
```

```checklist
{"title":"Before leaving","items":["Lock the door","Water plants"]}
```

```quiz
{"title":"Capital","options":["Porto","Lisbon"],"correct":1}
```

```details
{"title":"More","text":"Hidden until opened."}
```

```map
{"title":"Stops","markers":[{"label":"Lisbon","latitude":38.72,"longitude":-9.14}]}
```

```recipe
{"title":"Pancakes","servings":4,"ingredients":["200 g flour","2 eggs"],"steps":["Mix","Fry"]}
```

```form
{"title":"RSVP","fields":[{"label":"Name","type":"text"},{"label":"Coming","type":"toggle","value":true}]}
```

```color
{"title":"Accent","value":"#6586a6"}
```

```timeline
{"title":"Trip","events":[{"date":"2027-03-14","label":"Fly out"}]}
```

```diagram
{"title":"Flow","nodes":["Plan","Book"],"edges":[["Plan","Book"]]}
```

```document
{"title":"Brief","sections":[{"heading":"Goal","text":"See the city."}]}
```

```compare
{"title":"Hotels","columns":["Price"],"rows":[{"label":"A","values":["120"]}]}
```

```calculator
{"title": "Not valid JSON",
```

After the blocks.
