# Common Migration Patterns

## React Class to Hooks

```tsx
// Before (Class)
class Counter extends React.Component {
  state = { count: 0 };
  render() {
    return <div>{this.state.count}</div>;
  }
}

// After (Hooks)
function Counter() {
  const [count, setCount] = useState(0);
  return <div>{count}</div>;
}
```

## Express to FastAPI

```python
# Before
@app.route('/users', methods=['GET'])
def get_users():
    return jsonify(users)

# After
@app.get('/users')
def get_users():
    return users
```
