import { db } from './db.ts';

export function seedStarterCatalog(admin1Id: number, admin2Id: number): void {
  const categoryNames = [
    'Whisky & Bourbon',
    'Vodka & Gin',
    'Beers & Ciders',
    'Rum & Brandy',
    'Wines',
    'Mixers & Soft Drinks',
  ];

  const categoryMap = new Map<string, number>();
  categoryNames.forEach((name, idx) => {
    db.prepare(`INSERT OR IGNORE INTO categories (name, sort_order) VALUES (?, ?)`).run(name, idx + 1);
    const row = db.prepare(`SELECT id FROM categories WHERE name = ?`).get(name);
    if (row) categoryMap.set(name, Number(row['id']));
  });

  const starterProducts: Array<{
    ownerId: 'ADMIN_1' | 'ADMIN_2';
    createdBy: number;
    category: string;
    name: string;
    sku: string;
    unitType: 'BOTTLE' | 'CAN_UNIT' | 'DRUM';
    bottleSizeMl: number;
    shotSizeMl: number;
    isLiquor: number;
    allowShotSales: number;
    purchasePrice: number;
    sellingPrice: number;
    shotSellingPrice: number;
    lowStockThreshold: number;
    initialSealed: number;
    openOneBottle: boolean;
  }> = [
    {
      ownerId: 'ADMIN_1',
      createdBy: admin1Id,
      category: 'Whisky & Bourbon',
      name: 'Jameson Irish Whiskey 750ml',
      sku: 'A1-JAM-750',
      unitType: 'BOTTLE',
      bottleSizeMl: 750,
      shotSizeMl: 30,
      isLiquor: 1,
      allowShotSales: 1,
      purchasePrice: 2800,
      sellingPrice: 4000,
      shotSellingPrice: 250,
      lowStockThreshold: 4,
      initialSealed: 6,
      openOneBottle: true,
    },
    {
      ownerId: 'ADMIN_1',
      createdBy: admin1Id,
      category: 'Beers & Ciders',
      name: 'Guinness Foreign Extra 500ml',
      sku: 'A1-GUI-500',
      unitType: 'CAN_UNIT',
      bottleSizeMl: 500,
      shotSizeMl: 0,
      isLiquor: 1,
      allowShotSales: 0,
      purchasePrice: 195,
      sellingPrice: 300,
      shotSellingPrice: 0,
      lowStockThreshold: 12,
      initialSealed: 36,
      openOneBottle: false,
    },
    {
      ownerId: 'ADMIN_1',
      createdBy: admin1Id,
      category: 'Whisky & Bourbon',
      name: 'Johnnie Walker Black 1L',
      sku: 'A1-JWB-1000',
      unitType: 'BOTTLE',
      bottleSizeMl: 1000,
      shotSizeMl: 30,
      isLiquor: 1,
      allowShotSales: 1,
      purchasePrice: 3900,
      sellingPrice: 5400,
      shotSellingPrice: 320,
      lowStockThreshold: 3,
      initialSealed: 4,
      openOneBottle: true,
    },
    {
      ownerId: 'ADMIN_1',
      createdBy: admin1Id,
      category: 'Vodka & Gin',
      name: 'Gilbeys London Dry Gin 750ml',
      sku: 'A1-GIL-750',
      unitType: 'BOTTLE',
      bottleSizeMl: 750,
      shotSizeMl: 30,
      isLiquor: 1,
      allowShotSales: 1,
      purchasePrice: 1350,
      sellingPrice: 2100,
      shotSellingPrice: 150,
      lowStockThreshold: 4,
      initialSealed: 5,
      openOneBottle: false,
    },
    {
      ownerId: 'ADMIN_1',
      createdBy: admin1Id,
      category: 'Mixers & Soft Drinks',
      name: 'Schweppes Tonic Water 330ml',
      sku: 'A1-TON-330',
      unitType: 'CAN_UNIT',
      bottleSizeMl: 330,
      shotSizeMl: 0,
      isLiquor: 0,
      allowShotSales: 0,
      purchasePrice: 75,
      sellingPrice: 150,
      shotSellingPrice: 0,
      lowStockThreshold: 12,
      initialSealed: 24,
      openOneBottle: false,
    },
    {
      ownerId: 'ADMIN_2',
      createdBy: admin2Id,
      category: 'Vodka & Gin',
      name: 'Smirnoff Red Vodka 750ml',
      sku: 'A2-SMI-750',
      unitType: 'BOTTLE',
      bottleSizeMl: 750,
      shotSizeMl: 30,
      isLiquor: 1,
      allowShotSales: 1,
      purchasePrice: 1650,
      sellingPrice: 2500,
      shotSellingPrice: 180,
      lowStockThreshold: 4,
      initialSealed: 6,
      openOneBottle: true,
    },
    {
      ownerId: 'ADMIN_2',
      createdBy: admin2Id,
      category: 'Beers & Ciders',
      name: 'Heineken Lager 330ml',
      sku: 'A2-HEI-330',
      unitType: 'CAN_UNIT',
      bottleSizeMl: 330,
      shotSizeMl: 0,
      isLiquor: 1,
      allowShotSales: 0,
      purchasePrice: 220,
      sellingPrice: 350,
      shotSellingPrice: 0,
      lowStockThreshold: 12,
      initialSealed: 30,
      openOneBottle: false,
    },
    {
      ownerId: 'ADMIN_2',
      createdBy: admin2Id,
      category: 'Rum & Brandy',
      name: 'Captain Morgan Spiced Gold 750ml',
      sku: 'A2-CAP-750',
      unitType: 'BOTTLE',
      bottleSizeMl: 750,
      shotSizeMl: 30,
      isLiquor: 1,
      allowShotSales: 1,
      purchasePrice: 1950,
      sellingPrice: 2900,
      shotSellingPrice: 200,
      lowStockThreshold: 3,
      initialSealed: 4,
      openOneBottle: true,
    },
    {
      ownerId: 'ADMIN_2',
      createdBy: admin2Id,
      category: 'Wines',
      name: 'Four Cousins Sweet Red 750ml',
      sku: 'A2-FCW-750',
      unitType: 'BOTTLE',
      bottleSizeMl: 750,
      shotSizeMl: 150,
      isLiquor: 1,
      allowShotSales: 1,
      purchasePrice: 950,
      sellingPrice: 1600,
      shotSellingPrice: 400,
      lowStockThreshold: 4,
      initialSealed: 7,
      openOneBottle: false,
    },
    {
      ownerId: 'ADMIN_2',
      createdBy: admin2Id,
      category: 'Beers & Ciders',
      name: 'Tusker Lager 500ml',
      sku: 'A2-TUS-500',
      unitType: 'CAN_UNIT',
      bottleSizeMl: 500,
      shotSizeMl: 0,
      isLiquor: 1,
      allowShotSales: 0,
      purchasePrice: 185,
      sellingPrice: 280,
      shotSellingPrice: 0,
      lowStockThreshold: 15,
      initialSealed: 40,
      openOneBottle: false,
    },
  ];

  for (const item of starterProducts) {
    const catId = categoryMap.get(item.category) ?? null;
    const prodRes = db
      .prepare(
        `INSERT INTO products (
          owner_id, category_id, name, sku, unit_type, bottle_size_ml, shot_size_ml,
          is_liquor, allow_shot_sales, purchase_price, selling_price, shot_selling_price,
          low_stock_threshold, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        item.ownerId,
        catId,
        item.name,
        item.sku,
        item.unitType,
        item.bottleSizeMl,
        item.shotSizeMl,
        item.isLiquor,
        item.allowShotSales,
        item.purchasePrice,
        item.sellingPrice,
        item.shotSellingPrice,
        item.lowStockThreshold,
        item.createdBy
      );
    const productId = Number(prodRes.lastInsertRowid);

    if (item.allowShotSales === 1 && item.shotSizeMl > 0) {
      const label = item.shotSizeMl >= 125 ? `${item.shotSizeMl}ml Glass` : 'Single Shot';
      db.prepare(
        `INSERT INTO product_pour_variants (product_id, owner_id, label, volume_ml, selling_price, is_active, sort_order)
         VALUES (?, ?, ?, ?, ?, 1, 0)`
      ).run(productId, item.ownerId, label, item.shotSizeMl, item.shotSellingPrice);
    }

    const batchRes = db
      .prepare(
        `INSERT INTO stock_batches (
          product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
          supplier_name, reference_note, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        productId,
        item.ownerId,
        item.initialSealed,
        item.purchasePrice,
        item.purchasePrice * item.initialSealed,
        'Initial Opening Stock',
        'Starter Inventory Batch',
        item.createdBy
      );
    const batchId = Number(batchRes.lastInsertRowid);

    let sealedCount = item.initialSealed;
    let openedCount = 0;
    let remainingMl = 0;

    if (item.unitType === 'BOTTLE' || item.unitType === 'DRUM') {
      for (let i = 1; i <= item.initialSealed; i++) {
        const isOpened = item.openOneBottle && i === 1;
        const status = isOpened ? 'OPENED' : 'SEALED';
        if (isOpened) {
          sealedCount -= 1;
          openedCount += 1;
          remainingMl += item.bottleSizeMl;
        }
        db.prepare(
          `INSERT INTO bottles (
            product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml,
            status, opened_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          productId,
          item.ownerId,
          batchId,
          `${item.sku}-${String(i).padStart(3, '0')}`,
          item.bottleSizeMl,
          item.bottleSizeMl,
          status,
          isOpened ? new Date().toISOString() : null
        );
      }
      db.prepare(
        `INSERT INTO inventories (
          product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(productId, item.ownerId, sealedCount, openedCount, remainingMl, 0);
    } else {
      db.prepare(
        `INSERT INTO inventories (
          product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(productId, item.ownerId, 0, 0, 0, item.initialSealed);
    }

    db.prepare(
      `INSERT INTO stock_movements (
        product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, created_by
      ) VALUES (?, ?, 'PURCHASE', ?, ?, 'Initial Opening Stock', ?)`
    ).run(
      productId,
      item.ownerId,
      item.initialSealed,
      item.unitType === 'BOTTLE' || item.unitType === 'DRUM' ? item.initialSealed * item.bottleSizeMl : 0,
      item.createdBy
    );
  }
}
