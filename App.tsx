import { useEffect, useRef } from 'react';
import { ActivityIndicator, AppState, Image, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { AppProvider, useApp } from './src/app/store';
import { colors } from './src/app/theme';
import { IconName } from './src/app/ui';
import { awayIsAllowed, clearAway } from './src/app/lock';
import { cloudConfigured, cloudSession, uploadBackup } from './src/app/cloud';
import { hasUsers, Permission } from './src/domain/users';
import { LockScreen, SetupScreen } from './src/screens/auth';
import { HomeScreen, MoreScreen } from './src/screens/home';
import { CheckoutScreen, SaleDetailScreen, SalesHistoryScreen, SellScreen } from './src/screens/sell';
import { CategoriesScreen, ProductDetailScreen, ProductFormScreen, ProductsScreen } from './src/screens/products';
import { CustomerDetailScreen, CustomerFormScreen, CustomersScreen } from './src/screens/customers';
import { CashUpScreen, ExpensesScreen } from './src/screens/money';
import { PurchaseDetailScreen, PurchaseFormScreen, SupplierDetailScreen, SupplierFormScreen, SuppliersScreen } from './src/screens/suppliers';
import { OrderDetailScreen, OrderFormScreen, OrdersScreen } from './src/screens/orders';
import { ReportsScreen } from './src/screens/reports';
import {
  BackupScreen, BusinessScreen, CatalogueScreen, DiscountsScreen, PreferencesScreen, SecurityScreen, UsersScreen,
} from './src/screens/settings';
import { ScannerScreen } from './src/screens/scanner';
import { MpesaScreen } from './src/screens/mpesa';
import { useMpesaSync } from './src/app/mpesa';

const Stack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();

const theme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, primary: colors.primary, background: colors.bg, card: colors.card, text: colors.text, border: colors.border },
};

const icon = (name: IconName) => ({ color, size }: { color: string; size: number }) => <Ionicons name={name} color={color} size={size} />;

function HomeTabs() {
  const { profile } = useApp();
  return (
    <Tabs.Navigator
      screenOptions={{
        tabBarActiveTintColor: colors.accent,
        headerLeft: () => <Image source={require('./assets/logo-ze-short.png')} style={{ width: 44, height: 32, marginLeft: 14 }} resizeMode="contain" accessibilityLabel="Zunkuft Enterprises" />,
      }}
    >
      <Tabs.Screen name="Home" component={HomeScreen} options={{ title: profile.name, tabBarLabel: 'Home', tabBarIcon: icon('home-outline') }} />
      <Tabs.Screen name="Sell" component={SellScreen} options={{ title: 'New sale', tabBarLabel: 'Sell', tabBarIcon: icon('cart-outline') }} />
      <Tabs.Screen name="Products" component={ProductsScreen} options={{ tabBarIcon: icon('bag-outline') }} />
      <Tabs.Screen name="Customers" component={CustomersScreen} options={{ tabBarIcon: icon('people-outline') }} />
      <Tabs.Screen name="More" component={MoreScreen} options={{ tabBarIcon: icon('menu-outline') }} />
    </Tabs.Navigator>
  );
}

// Screens a cashier or manager must not reach, even through a link from another screen.
const SCREENS: [string, React.ComponentType<any>, string, Permission?][] = [
  ['Checkout', CheckoutScreen, 'Checkout', 'sell'],
  ['SaleDetail', SaleDetailScreen, 'Receipt'],
  ['SalesHistory', SalesHistoryScreen, 'Sales and receipts'],
  ['Scanner', ScannerScreen, 'Scan barcode'],
  ['ProductDetail', ProductDetailScreen, 'Product'],
  ['ProductForm', ProductFormScreen, 'Product details', 'manage_products'],
  ['Categories', CategoriesScreen, 'Categories', 'manage_products'],
  ['CustomerDetail', CustomerDetailScreen, 'Customer'],
  ['CustomerForm', CustomerFormScreen, 'Customer details', 'manage_customers'],
  ['Orders', OrdersScreen, 'Orders'],
  ['OrderForm', OrderFormScreen, 'New order'],
  ['OrderDetail', OrderDetailScreen, 'Order'],
  ['Expenses', ExpensesScreen, 'Expenses', 'record_expenses'],
  ['CashUp', CashUpScreen, 'Daily cash-up', 'close_cash'],
  ['Suppliers', SuppliersScreen, 'Suppliers and purchases', 'manage_purchases'],
  ['SupplierDetail', SupplierDetailScreen, 'Supplier', 'manage_purchases'],
  ['SupplierForm', SupplierFormScreen, 'Supplier details', 'manage_purchases'],
  ['PurchaseForm', PurchaseFormScreen, 'Stock bought', 'manage_purchases'],
  ['PurchaseDetail', PurchaseDetailScreen, 'Purchase', 'manage_purchases'],
  ['Reports', ReportsScreen, 'Reports', 'view_profit'],
  ['Catalogue', CatalogueScreen, 'Share catalogue'],
  ['Discounts', DiscountsScreen, 'Discount codes', 'edit_settings'],
  ['Business', BusinessScreen, 'Business profile', 'edit_settings'],
  ['Preferences', PreferencesScreen, 'Preferences', 'edit_settings'],
  ['Users', UsersScreen, 'Staff and PIN', 'manage_users'],
  ['Security', SecurityScreen, 'Lock and fingerprint'],
  ['Backup', BackupScreen, 'Backup and restore', 'backup'],
  ['Mpesa', MpesaScreen, 'M-Pesa capture', 'sell'],
];

const LOCK_AFTER_MS = 60_000;
const BACKUP_EVERY_MS = 10 * 60_000;

function Root() {
  const { db, shop, user, locked, setLocked, setupDone, can, version } = useApp();
  const leftAt = useRef(0);
  const dirty = useRef(true);
  const lastTry = useRef(0);
  useMpesaSync(db);

  useEffect(() => {
    dirty.current = true;
  }, [version]);

  useEffect(() => {
    // Upload in the background when there is something new; silently retry later if offline.
    const backup = async (leaving: boolean) => {
      if (!setupDone || !dirty.current || !cloudConfigured() || !(await cloudSession())) return;
      if (!leaving && Date.now() - lastTry.current < BACKUP_EVERY_MS) return;
      lastTry.current = Date.now();
      dirty.current = false;
      try {
        await uploadBackup(db, shop.id, shop.name);
      } catch {
        dirty.current = true;
      }
    };
    const timer = setInterval(() => backup(false), 60_000);
    const sub = AppState.addEventListener('change', async (state) => {
      if (state === 'background') {
        leftAt.current = Date.now();
        backup(true);
      } else if (state === 'active' && leftAt.current) {
        const away = Date.now() - leftAt.current;
        const excused = awayIsAllowed();
        leftAt.current = 0;
        clearAway();
        if (away > LOCK_AFTER_MS && !excused && (await hasUsers(db))) setLocked(true);
        backup(false);
      }
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [db, shop, setupDone, setLocked]);

  if (!setupDone && !locked) return <SetupScreen />;
  // Nothing behind the lock is rendered until someone has signed in.
  if (locked && !user) return <LockScreen />;
  return (
    <>
      <NavigationContainer theme={theme} key={`${shop.id}:${user?.id ?? 0}`}>
        <Stack.Navigator screenOptions={{ headerTintColor: colors.primary }}>
          <Stack.Screen name="Tabs" component={HomeTabs} options={{ headerShown: false }} />
          {SCREENS.filter(([, , , p]) => !p || can(p)).map(([name, component, title]) => (
            <Stack.Screen key={name} name={name} component={component} options={{ title }} />
          ))}
        </Stack.Navigator>
      </NavigationContainer>
      {locked ? <LockScreen /> : null}
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProvider
        fallback={(error) => (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            {error ? <Text>Could not open your records: {error}</Text> : <ActivityIndicator color={colors.primary} />}
          </View>
        )}
      >
        <Root />
      </AppProvider>
      <StatusBar style="dark" />
    </SafeAreaProvider>
  );
}
