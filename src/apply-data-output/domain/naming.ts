// Имя элемента схемы из имени элемента модели: OrderItem -> order_item.

export function toSnakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}
